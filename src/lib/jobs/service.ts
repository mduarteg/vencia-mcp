/**
 * Job service: the only writes that reach pey. Called after the owner approves at
 * /aprobar/<code> (T06); MCP tools never call it directly.
 *
 * createJob
 * - Idempotency key = sha256 of (client name, description, total, creation day in Mexico City),
 *   normalized. A second identical call the same day returns the existing job without a new QR.
 * - Client row, job row and QR happen in one transaction: the job id goes into the QR's
 *   metadata and numRef, and a pey failure rolls everything back (an unpublished QR is harmless
 *   and identity ids are never reused, so a lost QR can't point at a future job).
 *
 * chargeBalance
 * - A push can't be taken back, so it is never sent inside a transaction that could roll back.
 *   The push_charges row is reserved first (job row locked), pey is called outside the
 *   transaction, and the row is then completed with pey's ids.
 * - While a SENT charge has not expired, no second push goes out for that job.
 * - A definite rejection from pey frees the reservation; an ambiguous failure (timeout, network,
 *   5xx, unreadable answer) keeps it until it expires, because the push may have gone out.
 *
 * Every attempt, failures included, lands in audit_log. Phones are masked there.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { businessDay, isIsoDate } from "@/lib/dates";
import { auditLog, clients, jobs, payments, pushCharges } from "@/lib/db/schema";
import { balanceCents } from "@/lib/ledger";
import type { Db } from "@/lib/payments/webhook";
import { PeyApiError, PeyValidationError, PUSH_MAX_CENTS, type PeyClient } from "@/lib/pey/client";
import { JOB_ID_METADATA_KEY } from "@/lib/pey/webhook";

export const PUSH_EXPIRATION_S = 3600;
const CONCEPT_MAX = 40;
const NUM_REF_MAX = 9_999_999;

export type JobServiceErrorCode =
  | "INVALID_INPUT"
  | "JOB_NOT_FOUND"
  | "JOB_CLOSED"
  | "NO_BALANCE"
  | "NO_PHONE"
  | "PUSH_REJECTED"
  | "PUSH_UNCERTAIN"
  | "QR_FAILED"
  | "BALANCE_CHANGED"
  | "NOT_ALLOWED";

export class JobServiceError extends Error {
  override name = "JobServiceError";
  constructor(
    readonly code: JobServiceErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface JobServiceDeps {
  db: Db;
  pey: Pick<PeyClient, "createQr" | "sendPush">;
  /** Who approved the action ("owner", "judge"), for the audit log. */
  actor: string;
  now?: () => Date;
}

// ---------- helpers ----------

function normalizeText(s: string): string {
  return s.normalize("NFC").trim().replace(/\s+/g, " ");
}

/** Bank-app concept: ASCII letters, digits and basic punctuation, at most 40 chars. */
export function toConcept(description: string): string {
  const ascii = description
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 .,:;#()/_+-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (ascii || "Trabajo").slice(0, CONCEPT_MAX).trim();
}

export function maskPhone(phone10: string | null | undefined): string | null {
  return phone10 ? `•••${phone10.slice(-4)}` : null;
}

export function idempotencyKeyFor(clientName: string, description: string, totalCents: number, day: string): string {
  const parts = [normalizeText(clientName).toLowerCase(), normalizeText(description).toLowerCase(), totalCents, day];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function newPublicToken(): string {
  return randomBytes(24).toString("base64url");
}

function numRefFor(jobId: number): string {
  return String(((jobId - 1) % NUM_REF_MAX) + 1);
}

async function audit(db: Db, actor: string, action: string, payload: unknown, result: string): Promise<void> {
  try {
    await db.insert(auditLog).values({ actor, action, payloadJson: payload, result: result.slice(0, 1000) });
  } catch (err) {
    // Never hide the real outcome because the audit insert failed.
    console.error(`audit_log insert failed for ${action}: ${(err as Error).message}`);
  }
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---------- createJob ----------

export interface CreateJobInput {
  clientName: string;
  /** 10 digits, needed later for the balance push. */
  phone10?: string | null;
  description: string;
  totalCents: number;
  depositCents: number;
  /** "YYYY-MM-DD" (Mexico City), optional. */
  dueOn?: string | null;
  /** QR lifetime in seconds: 0 (default) never expires; judges' jobs use a finite one. */
  qrExpirationSeconds?: number;
}

export type JobRow = typeof jobs.$inferSelect;
export type ClientRow = typeof clients.$inferSelect;

export interface CreateJobResult {
  job: JobRow;
  client: ClientRow;
  /** false when an identical job already existed (idempotency hit). */
  created: boolean;
}

function validateCreate(input: CreateJobInput) {
  const clientName = normalizeText(input.clientName ?? "");
  const description = normalizeText(input.description ?? "");
  const phone10 = input.phone10 ? input.phone10.replace(/\D/g, "") : null;
  const fail = (m: string) => {
    throw new JobServiceError("INVALID_INPUT", m);
  };
  if (!clientName || clientName.length > 120) fail("client name is required (max 120 chars)");
  if (!description || description.length > 500) fail("description is required (max 500 chars)");
  if (phone10 !== null && !/^[0-9]{10}$/.test(phone10)) fail("phone must have 10 digits");
  if (!Number.isSafeInteger(input.totalCents) || input.totalCents <= 0) fail("total must be a positive amount of cents");
  if (input.totalCents > PUSH_MAX_CENTS) fail("total exceeds 1,000,000 MXN");
  if (!Number.isSafeInteger(input.depositCents) || input.depositCents < 0 || input.depositCents > input.totalCents) {
    fail("deposit must be between 0 and the total");
  }
  const dueOn = input.dueOn ?? null;
  if (dueOn !== null && !isIsoDate(dueOn)) fail("due date must be YYYY-MM-DD");
  const exp = input.qrExpirationSeconds ?? 0;
  if (!Number.isInteger(exp) || exp < 0 || (exp > 0 && exp < 360)) fail("QR expiration must be 0 or at least 360 s");
  return { clientName, description, phone10, dueOn, qrExpirationSeconds: exp };
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Same name and phone → that client. Same name without a phone → fill it in. A client with the
 * same name but another phone is never overwritten (older jobs would push to the new number):
 * a new client row is created instead.
 */
async function findOrCreateClient(tx: Tx, name: string, phone10: string | null): Promise<ClientRow> {
  const sameName = await tx
    .select()
    .from(clients)
    .where(sql`lower(${clients.name}) = lower(${name})`)
    .orderBy(asc(clients.id));

  if (phone10 === null) {
    if (sameName.length > 0) return sameName[0];
  } else {
    const samePhone = sameName.find((c) => c.phone10 === phone10);
    if (samePhone) return samePhone;
    const noPhone = sameName.find((c) => c.phone10 === null);
    if (noPhone) {
      const [updated] = await tx
        .update(clients)
        .set({ phone10 })
        .where(and(eq(clients.id, noPhone.id), isNull(clients.phone10)))
        .returning();
      if (updated) return updated;
    }
  }
  const [created] = await tx.insert(clients).values({ name, phone10 }).returning();
  return created;
}

export async function createJob(deps: JobServiceDeps, input: CreateJobInput): Promise<CreateJobResult> {
  const { db, pey, actor } = deps;
  const now = deps.now?.() ?? new Date();
  const auditPayload = {
    clientName: input.clientName,
    phone: maskPhone(input.phone10),
    description: input.description,
    totalCents: input.totalCents,
    depositCents: input.depositCents,
    dueOn: input.dueOn ?? null,
  };

  let v: ReturnType<typeof validateCreate>;
  try {
    v = validateCreate(input);
  } catch (err) {
    await audit(db, actor, "create_job", auditPayload, `error: ${errorMessage(err)}`);
    throw err;
  }
  const idempotencyKey = idempotencyKeyFor(v.clientName, v.description, input.totalCents, businessDay(now));

  try {
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(jobs).where(eq(jobs.idempotencyKey, idempotencyKey)).limit(1);
      if (existing) {
        const [client] = await tx.select().from(clients).where(eq(clients.id, existing.clientId));
        return { job: existing, client, created: false };
      }

      const client = await findOrCreateClient(tx, v.clientName, v.phone10);
      const [inserted] = await tx
        .insert(jobs)
        .values({
          clientId: client.id,
          description: v.description,
          totalCents: input.totalCents,
          depositCents: input.depositCents,
          dueOn: v.dueOn,
          publicToken: newPublicToken(),
          idempotencyKey,
        })
        .onConflictDoNothing({ target: jobs.idempotencyKey })
        .returning();
      if (!inserted) {
        // A concurrent identical call won the race.
        const [winner] = await tx.select().from(jobs).where(eq(jobs.idempotencyKey, idempotencyKey));
        const [winnerClient] = await tx.select().from(clients).where(eq(clients.id, winner.clientId));
        return { job: winner, client: winnerClient, created: false };
      }

      const numRef = numRefFor(inserted.id);
      let qr;
      try {
        qr = await pey.createQr({
          amountCents: 0,
          expirationSeconds: v.qrExpirationSeconds,
          concept: toConcept(v.description),
          numRef,
          generateImage: true,
          metadata: { [JOB_ID_METADATA_KEY]: inserted.id },
        });
      } catch (err) {
        throw new JobServiceError("QR_FAILED", `pey QR creation failed: ${errorMessage(err)}`);
      }

      const [job] = await tx
        .update(jobs)
        .set({ peyQrId: qr.id, qrString: qr.qrString, qrPngB64: qr.qrImage ?? null, numRef })
        .where(eq(jobs.id, inserted.id))
        .returning();
      return { job, client, created: true };
    });

    await audit(
      db,
      actor,
      "create_job",
      { ...auditPayload, jobId: result.job.id, peyQrId: result.job.peyQrId },
      result.created ? "ok" : "duplicate",
    );
    return result;
  } catch (err) {
    await audit(db, actor, "create_job", auditPayload, `error: ${errorMessage(err)}`);
    throw err;
  }
}

// ---------- chargeBalance ----------

export type PushChargeRow = typeof pushCharges.$inferSelect;

export interface ChargeBalanceResult {
  pushCharge: PushChargeRow;
  /** true when an unexpired push was already out: nothing new was sent. */
  alreadySent: boolean;
  /** Masked phone the push went to. */
  phone: string;
}

/** Definite: pey (or our own validation) refused, so nothing reached the phone. */
function isDefiniteRejection(err: unknown): boolean {
  if (err instanceof PeyValidationError) return true;
  return err instanceof PeyApiError && err.status >= 400 && err.status < 500;
}

/** Conditions checked with the job row locked, right before the push is reserved. */
export interface ChargeBalanceGuards {
  /** The amount the person approved: if the balance moved since, nothing is sent. */
  expectedCents?: number;
  /** Upper bound for the push (judges' cap). */
  maxCents?: number;
  /** Only these phones may receive the push (judges' allowlist). */
  allowedPhones?: readonly string[];
}

export async function chargeBalance(
  deps: JobServiceDeps,
  jobId: number,
  guards: ChargeBalanceGuards = {},
): Promise<ChargeBalanceResult> {
  const { db, pey, actor } = deps;
  const now = deps.now?.() ?? new Date();
  const payload: Record<string, unknown> = { jobId };

  // 1. Reserve.
  let reserved: { charge: PushChargeRow; alreadySent: boolean; phone10: string; description: string };
  try {
    reserved = await db.transaction(async (tx) => {
      const [job] = await tx
        .select({
          id: jobs.id,
          status: jobs.status,
          totalCents: jobs.totalCents,
          description: jobs.description,
          clientId: jobs.clientId,
        })
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .for("update");
      if (!job) throw new JobServiceError("JOB_NOT_FOUND", `job ${jobId} not found`);
      if (job.status === "PAID_OFF" || job.status === "CANCELED") {
        throw new JobServiceError("JOB_CLOSED", `job ${jobId} is ${job.status}`);
      }
      const [client] = await tx.select({ phone10: clients.phone10 }).from(clients).where(eq(clients.id, job.clientId));
      if (!client?.phone10) throw new JobServiceError("NO_PHONE", `client of job ${jobId} has no phone`);
      if (guards.allowedPhones && !guards.allowedPhones.includes(client.phone10)) {
        throw new JobServiceError("NOT_ALLOWED", `phone of job ${jobId} is not in the allowlist`);
      }

      const [pending] = await tx
        .select()
        .from(pushCharges)
        .where(and(eq(pushCharges.jobId, jobId), eq(pushCharges.status, "SENT"), gt(pushCharges.expiresAt, now)))
        .orderBy(asc(pushCharges.id))
        .limit(1);
      if (pending) return { charge: pending, alreadySent: true, phone10: client.phone10, description: job.description };

      const recorded = await tx
        .select({ peyTransactionId: payments.peyTransactionId, appliedCents: payments.appliedCents })
        .from(payments)
        .where(eq(payments.jobId, jobId));
      const balance = balanceCents({ totalCents: job.totalCents, payments: recorded });
      if (balance <= 0) throw new JobServiceError("NO_BALANCE", `job ${jobId} has no balance`);
      if (guards.expectedCents !== undefined && balance !== guards.expectedCents) {
        throw new JobServiceError("BALANCE_CHANGED", `balance of job ${jobId} is ${balance}, approved ${guards.expectedCents}`);
      }
      if (guards.maxCents !== undefined && balance > guards.maxCents) {
        throw new JobServiceError("NOT_ALLOWED", `balance ${balance} exceeds the cap of ${guards.maxCents}`);
      }

      const [charge] = await tx
        .insert(pushCharges)
        .values({
          jobId,
          amountCents: balance,
          status: "SENT",
          expiresAt: new Date(now.getTime() + PUSH_EXPIRATION_S * 1000),
        })
        .returning();
      return { charge, alreadySent: false, phone10: client.phone10, description: job.description };
    });
  } catch (err) {
    await audit(db, actor, "charge_balance", payload, `error: ${errorMessage(err)}`);
    throw err;
  }

  const phone = maskPhone(reserved.phone10)!;
  Object.assign(payload, { phone, amountCents: reserved.charge.amountCents, pushChargeId: reserved.charge.id });
  if (reserved.alreadySent) {
    await audit(db, actor, "charge_balance", payload, "already_sent");
    return { pushCharge: reserved.charge, alreadySent: true, phone };
  }

  // 2. Send, outside any transaction.
  let sent;
  try {
    sent = await pey.sendPush({
      amountCents: reserved.charge.amountCents,
      phone10: reserved.phone10,
      concept: toConcept(reserved.description),
      expirationSeconds: PUSH_EXPIRATION_S,
      numRef: numRefFor(jobId),
      metadata: { [JOB_ID_METADATA_KEY]: jobId, push_charge_id: reserved.charge.id },
    });
  } catch (err) {
    if (isDefiniteRejection(err)) {
      await db.delete(pushCharges).where(eq(pushCharges.id, reserved.charge.id));
      await audit(db, actor, "charge_balance", payload, `error: ${errorMessage(err)}`);
      throw new JobServiceError("PUSH_REJECTED", `pey rejected the push: ${errorMessage(err)}`);
    }
    // The push may have reached the phone: keep the reservation so nothing is re-sent until it expires.
    await audit(db, actor, "charge_balance", payload, `uncertain: ${errorMessage(err)}`);
    throw new JobServiceError(
      "PUSH_UNCERTAIN",
      `push outcome unknown (kept as pending until ${reserved.charge.expiresAt?.toISOString()}): ${errorMessage(err)}`,
    );
  }

  // 3. Complete the reservation.
  let pushCharge: PushChargeRow;
  try {
    [pushCharge] = await db
      .update(pushCharges)
      .set({ peyTransactionId: sent.transactionId, codiId: sent.codiId })
      .where(eq(pushCharges.id, reserved.charge.id))
      .returning();
  } catch (err) {
    // The push is out; the reservation still blocks a second one. Keep pey's id in the audit log.
    await audit(
      db,
      actor,
      "charge_balance",
      { ...payload, peyTransactionId: sent.transactionId, codiId: sent.codiId },
      `sent_not_recorded: ${errorMessage(err)}`,
    );
    throw err;
  }
  await audit(db, actor, "charge_balance", { ...payload, peyTransactionId: sent.transactionId }, "ok");
  return { pushCharge, alreadySent: false, phone };
}
