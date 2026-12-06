/**
 * Records pey payment webhooks in the ledger.
 *
 * - Dedup by webhook-id: an event counts as done only once processed_at is set, so a
 *   first attempt that failed is processed again when pey retries.
 * - Dedup by pey transaction id: the same payment under a new webhook-id has no effect.
 * - Matching (plan rule 7) happens before the database transaction, network fallback included;
 *   the ledger effect (payment row, job status, push charge) happens in one transaction
 *   with the job row locked.
 * - Payloads are never logged: metadata carries payer bank data. It only goes to raw_json.
 */
import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "@/lib/db/schema";
import { jobs, payments, pushCharges, webhookEvents } from "@/lib/db/schema";
import { applyPayment, type IncomingPayment, type LedgerJob } from "@/lib/ledger";
import { mxnToCents } from "@/lib/pey/client";
import {
  describeWebhookForProbe,
  jobIdFromMetadata,
  PAYMENT_EVENT_TYPES,
  paymentReceivedSchema,
  verifyPeyWebhook,
  type PaymentReceivedEvent,
} from "@/lib/pey/webhook";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface WebhookDeps {
  /** GET /transaction/{id} → payableId (the QR id). Optional fallback when codiQrId matches no job. */
  lookupPayableId?: (transactionId: string) => Promise<string | undefined>;
}

export type MatchedBy = "codi_qr_id" | "payable_id" | "metadata" | "num_ref" | "push_charge" | "none";

export type ProcessResult =
  | { status: "duplicate_event" }
  | { status: "ignored"; type: string | null }
  | { status: "rejected"; error: string }
  | { status: "duplicate_transaction"; matchedBy: MatchedBy }
  | { status: "recorded"; matchedBy: MatchedBy; kind: string; jobId: number | null };

interface Match {
  jobId: number | null;
  pushChargeId: number | null;
  matchedBy: MatchedBy;
}

async function findJobIdBy(db: Db, where: SQL): Promise<number | null> {
  const rows = await db.select({ id: jobs.id }).from(jobs).where(where).limit(2);
  return rows.length === 1 ? rows[0].id : null;
}

/** Plan rule 7. QR: codiQrId → payableId → metadata job id → numRef. Push: transactionId. */
export async function matchPayment(db: Db, event: PaymentReceivedEvent, deps: WebhookDeps = {}): Promise<Match> {
  if (event.type === "codi.pn.payment_received") {
    const [charge] = await db
      .select({ id: pushCharges.id, jobId: pushCharges.jobId })
      .from(pushCharges)
      .where(eq(pushCharges.peyTransactionId, event.transactionId))
      .limit(1);
    if (charge) return { jobId: charge.jobId, pushChargeId: charge.id, matchedBy: "push_charge" };
    return { jobId: null, pushChargeId: null, matchedBy: "none" };
  }

  if (event.codiQrId) {
    const byQr = await findJobIdBy(db, eq(jobs.peyQrId, event.codiQrId));
    if (byQr !== null) return { jobId: byQr, pushChargeId: null, matchedBy: "codi_qr_id" };
  }

  if (deps.lookupPayableId) {
    let payableId: string | undefined;
    try {
      payableId = await deps.lookupPayableId(event.transactionId);
    } catch (err) {
      console.warn(`pey webhook: payableId lookup failed for ${event.transactionId}: ${(err as Error).message}`);
    }
    if (payableId) {
      const byPayable = await findJobIdBy(db, eq(jobs.peyQrId, payableId));
      if (byPayable !== null) return { jobId: byPayable, pushChargeId: null, matchedBy: "payable_id" };
    }
  }

  const metaJobId = jobIdFromMetadata(event);
  if (metaJobId !== null) {
    const byMeta = await findJobIdBy(db, eq(jobs.id, metaJobId));
    if (byMeta !== null) return { jobId: byMeta, pushChargeId: null, matchedBy: "metadata" };
  }

  if (event.numRef) {
    // num_ref is not unique: only trust it when exactly one job has it.
    const byRef = await findJobIdBy(db, eq(jobs.numRef, event.numRef));
    if (byRef !== null) return { jobId: byRef, pushChargeId: null, matchedBy: "num_ref" };
  }

  return { jobId: null, pushChargeId: null, matchedBy: "none" };
}

/** Applies a verified, parsed payment event in one transaction. */
async function recordPayment(
  db: Db,
  webhookId: string,
  event: PaymentReceivedEvent,
  rawJson: unknown,
  match: Match,
): Promise<ProcessResult> {
  return db.transaction(async (tx) => {
    const markProcessed = () =>
      tx
        .update(webhookEvents)
        .set({ processedAt: new Date(), error: null })
        .where(eq(webhookEvents.webhookId, webhookId));

    const txId = event.transactionId;
    const [existing] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.peyTransactionId, txId))
      .limit(1);
    if (existing) {
      await markProcessed();
      return { status: "duplicate_transaction", matchedBy: match.matchedBy };
    }

    let ledgerJob: LedgerJob | null = null;
    let paidOffAt: Date | null = null;
    if (match.jobId !== null) {
      const [job] = await tx
        .select({
          totalCents: jobs.totalCents,
          depositCents: jobs.depositCents,
          status: jobs.status,
          paidOffAt: jobs.paidOffAt,
        })
        .from(jobs)
        .where(eq(jobs.id, match.jobId))
        .for("update");
      if (!job) throw new Error(`matched job ${match.jobId} not found`);
      const recorded = await tx
        .select({ peyTransactionId: payments.peyTransactionId, appliedCents: payments.appliedCents })
        .from(payments)
        .where(eq(payments.jobId, match.jobId));
      ledgerJob = { ...job, payments: recorded };
      paidOffAt = job.paidOffAt;
    }

    const incoming: IncomingPayment = {
      peyTransactionId: txId,
      source: event.type === "codi.qr.payment_received" ? "CODI_QR" : "CODI_PUSH",
      amountCents: mxnToCents(event.amount),
      isBalanceCharge: match.pushChargeId !== null,
    };
    const result = applyPayment(ledgerJob, incoming);
    if (result.duplicate) {
      await markProcessed();
      return { status: "duplicate_transaction", matchedBy: match.matchedBy };
    }

    const inserted = await tx
      .insert(payments)
      .values({
        jobId: match.jobId,
        peyTransactionId: txId,
        source: incoming.source,
        kind: result.kind,
        amountCents: result.amountCents,
        appliedCents: result.appliedCents,
        overpaymentCents: result.overpaymentCents,
        paidAt: new Date(event.datePaid * 1000),
        rawJson,
      })
      .onConflictDoNothing({ target: payments.peyTransactionId })
      .returning({ id: payments.id });
    if (inserted.length === 0) {
      await markProcessed();
      return { status: "duplicate_transaction", matchedBy: match.matchedBy };
    }

    if (match.jobId !== null && result.newStatus !== null) {
      await tx
        .update(jobs)
        .set({
          status: result.newStatus,
          ...(result.newStatus === "PAID_OFF" && paidOffAt === null && { paidOffAt: new Date() }),
        })
        .where(eq(jobs.id, match.jobId));
    }
    if (match.pushChargeId !== null) {
      await tx.update(pushCharges).set({ status: "PAID" }).where(eq(pushCharges.id, match.pushChargeId));
    }

    await markProcessed();
    return { status: "recorded", matchedBy: match.matchedBy, kind: result.kind, jobId: match.jobId };
  });
}

/**
 * Stores and processes one verified webhook. Throws on unexpected failures (the error is
 * kept in webhook_events and the caller answers non-2xx so pey retries).
 */
export async function processPeyWebhook(
  db: Db,
  webhookId: string,
  body: unknown,
  deps: WebhookDeps = {},
): Promise<ProcessResult> {
  const type =
    typeof body === "object" && body !== null && typeof (body as { type?: unknown }).type === "string"
      ? (body as { type: string }).type
      : null;

  await db
    .insert(webhookEvents)
    .values({ webhookId, type, rawJson: body })
    .onConflictDoNothing({ target: webhookEvents.webhookId });
  const [stored] = await db
    .select({ processedAt: webhookEvents.processedAt })
    .from(webhookEvents)
    .where(eq(webhookEvents.webhookId, webhookId))
    .limit(1);
  if (stored?.processedAt) return { status: "duplicate_event" };

  const finish = (error: string | null) =>
    db
      .update(webhookEvents)
      .set({ processedAt: new Date(), error })
      .where(and(eq(webhookEvents.webhookId, webhookId), isNull(webhookEvents.processedAt)));

  // Other event types (e.g. payment_link.status_updated) are kept but have no ledger effect.
  if (type === null || !PAYMENT_EVENT_TYPES.has(type)) {
    await finish(null);
    return { status: "ignored", type };
  }

  const parsed = paymentReceivedSchema.safeParse(body);
  if (!parsed.success) {
    // A retry would carry the same body: record why and stop. The daily close against
    // GET /transaction/api-key still surfaces the payment as missing locally.
    const error = `invalid payload: ${parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"} ${i.message}`)
      .join("; ")}`;
    await finish(error);
    return { status: "rejected", error };
  }

  try {
    const match = await matchPayment(db, parsed.data, deps);
    return await recordPayment(db, webhookId, parsed.data, body, match);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(webhookEvents)
      .set({ error: message.slice(0, 1000) })
      .where(eq(webhookEvents.webhookId, webhookId))
      .catch(() => undefined);
    throw err;
  }
}

// ---------- HTTP ----------

export interface WebhookHandlerOptions extends WebhookDeps {
  getDb: () => Db;
  getSecret: () => string | undefined;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** POST /api/pey/webhook. Signature over the raw body first; 401 if invalid. */
export function createPeyWebhookHandler(opts: WebhookHandlerOptions) {
  return async function POST(req: Request): Promise<Response> {
    const secret = opts.getSecret();
    if (!secret) {
      console.error("pey webhook: PEY_WEBHOOK_SECRET is not set; refusing all events");
      return json(500, { error: "webhook not configured" });
    }

    const rawBody = await req.text();
    const verified = verifyPeyWebhook(rawBody, req.headers, secret);
    if (!verified.ok) return json(401, { error: verified.reason });

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json(400, { error: "body is not JSON" });
    }
    if (process.env.PEY_WEBHOOK_PROBE_LOG === "1") {
      console.log(describeWebhookForProbe(verified.webhookId, body));
    }

    try {
      const result = await processPeyWebhook(opts.getDb(), verified.webhookId, body, opts);
      if (result.status === "rejected") {
        console.error(`pey webhook ${verified.webhookId}: ${result.error}`);
      }
      return json(200, { ok: true, status: result.status });
    } catch (err) {
      console.error(`pey webhook ${verified.webhookId} failed: ${(err as Error).message}`);
      return json(500, { error: "processing failed" });
    }
  };
}
