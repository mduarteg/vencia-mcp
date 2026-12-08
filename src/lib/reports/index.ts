/**
 * Read-only queries behind the MCP read tools. No writes here, and the only pey call is a GET
 * (the list of transactions, to reconcile the daily close).
 *
 * "Overdue" has one definition, the ledger's: due_on before today (Mexico City), balance > 0
 * and status ACTIVE. A job still awaiting its deposit is never overdue.
 */
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { businessDay } from "@/lib/dates";
import { clients, jobs, payments, pushCharges, webhookEvents } from "@/lib/db/schema";
import { balanceCents, daysOverdue, paidCents, type JobStatus, type PaymentKind, type PaymentSource } from "@/lib/ledger";
import { mxnToCents, PeyApiError, type PeyClient, type PeyTransaction } from "@/lib/pey/client";
import type { Db } from "@/lib/payments/webhook";

export interface JobPaymentView {
  paidAt: Date;
  amountCents: number;
  appliedCents: number;
  overpaymentCents: number;
  kind: string;
  source: string;
}

export interface JobView {
  id: number;
  clientName: string;
  description: string;
  status: JobStatus;
  totalCents: number;
  depositCents: number;
  paidCents: number;
  balanceCents: number;
  dueOn: string | null;
  overdue: boolean;
  daysOverdue: number;
  publicToken: string;
  createdAt: Date;
  payments: JobPaymentView[];
  pendingPush: { amountCents: number; expiresAt: Date | null } | null;
}

async function buildViews(db: Db, rows: { job: typeof jobs.$inferSelect; clientName: string }[], now: Date): Promise<JobView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.job.id);
  const pays = await db.select().from(payments).where(inArray(payments.jobId, ids)).orderBy(asc(payments.paidAt));
  const pushes = await db
    .select()
    .from(pushCharges)
    .where(and(inArray(pushCharges.jobId, ids), eq(pushCharges.status, "SENT")))
    .orderBy(desc(pushCharges.id));
  const today = businessDay(now);
  return rows.map(({ job, clientName }) => {
    const jp = pays.filter((p) => p.jobId === job.id);
    const ledgerJob = { totalCents: job.totalCents, depositCents: job.depositCents, status: job.status, payments: jp };
    const push = pushes.find((p) => p.jobId === job.id && (p.expiresAt === null || p.expiresAt > now));
    return {
      id: job.id,
      clientName,
      description: job.description,
      status: job.status,
      totalCents: job.totalCents,
      depositCents: job.depositCents,
      paidCents: paidCents(ledgerJob),
      balanceCents: balanceCents(ledgerJob),
      dueOn: job.dueOn,
      overdue: daysOverdue({ ...ledgerJob, dueOn: job.dueOn }, today) > 0,
      daysOverdue: daysOverdue({ ...ledgerJob, dueOn: job.dueOn }, today),
      publicToken: job.publicToken,
      createdAt: job.createdAt,
      payments: jp.map((p) => ({
        paidAt: p.paidAt,
        amountCents: p.amountCents,
        appliedCents: p.appliedCents,
        overpaymentCents: p.overpaymentCents,
        kind: p.kind,
        source: p.source,
      })),
      pendingPush: push ? { amountCents: push.amountCents, expiresAt: push.expiresAt } : null,
    };
  });
}

/** By id, or by client name (partial, case-insensitive; most recent first, at most 5). */
export async function findJobs(
  db: Db,
  query: { jobId?: number; clientName?: string },
  now = new Date(),
): Promise<JobView[]> {
  const base = db.select({ job: jobs, clientName: clients.name }).from(jobs).innerJoin(clients, eq(clients.id, jobs.clientId));
  let rows;
  if (query.jobId !== undefined) {
    rows = await base.where(eq(jobs.id, query.jobId));
  } else if (query.clientName) {
    const pattern = `%${query.clientName.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    rows = await base.where(ilike(clients.name, pattern)).orderBy(desc(jobs.id)).limit(5);
  } else {
    rows = await base.orderBy(desc(jobs.id)).limit(5);
  }
  return buildViews(db, rows, now);
}

export interface DebtorView {
  jobId: number;
  clientName: string;
  description: string;
  status: JobStatus;
  balanceCents: number;
  dueOn: string | null;
  /** 0 unless the job is overdue (ledger definition). */
  daysOverdue: number;
  lastPaymentAt: Date | null;
  publicToken: string;
}

/** Open jobs with balance, ordered by due date (no date last). */
export async function whoOwesMe(db: Db, now = new Date()): Promise<DebtorView[]> {
  const rows = await db
    .select({ job: jobs, clientName: clients.name })
    .from(jobs)
    .innerJoin(clients, eq(clients.id, jobs.clientId))
    .where(inArray(jobs.status, ["AWAITING_DEPOSIT", "ACTIVE"]))
    .orderBy(sql`${jobs.dueOn} asc nulls last`, asc(jobs.id));
  const views = await buildViews(db, rows, now);
  return views
    .filter((v) => v.balanceCents > 0)
    .map((v) => ({
      jobId: v.id,
      clientName: v.clientName,
      description: v.description,
      status: v.status,
      balanceCents: v.balanceCents,
      dueOn: v.dueOn,
      daysOverdue: v.daysOverdue,
      lastPaymentAt: v.payments.length > 0 ? v.payments[v.payments.length - 1].paidAt : null,
      publicToken: v.publicToken,
    }));
}

// ---------- reconciliation against pey ----------

/** A local payment as the reconciliation sees it. */
export interface LocalPaymentRef {
  paymentId: number;
  jobId: number | null;
  peyTransactionId: string | null;
  source: PaymentSource;
  amountCents: number;
  paidAt: Date;
}

/** Only id, amount and time leave pey's side: its metadata and description carry payer data. */
export interface PeyTxRef {
  transactionId: string;
  amountCents: number;
  paidAt: Date | null;
}

export interface Reconciliation {
  /** Local payments of the day found in pey as PAID with the same amount. */
  matchedCount: number;
  /** Paid in pey on the day, with no local payment on any day. */
  missingLocally: PeyTxRef[];
  /** Local CoDi payments of the day that pey does not list as paid. */
  missingInPey: (LocalPaymentRef & { peyStatus: string | null })[];
  /** Same transaction, different amount. */
  amountMismatches: (LocalPaymentRef & { peyAmountCents: number })[];
  /** Cash payments of the day: they never go through pey, so they are not reconciled. */
  cashCount: number;
}

function peyCents(tx: PeyTransaction): number[] {
  // pey's `amount` is the total charged; the webhook may carry the base. Either one matches.
  const out = [tx.amountCents];
  if (typeof tx.amountBreakdown?.base === "number") out.push(mxnToCents(tx.amountBreakdown.base));
  return out;
}

function peyPaidAt(tx: PeyTransaction): Date | null {
  return typeof tx.datePaid === "number" ? new Date(tx.datePaid * 1000) : null;
}

/**
 * Pure reconciliation of one Mexico City day. Transactions are joined by pey id across every day
 * (a payment recorded at 23:59 that pey stamps 00:00 still matches); the day only decides what
 * is reported. Non-PAID pey transactions (pending or rejected pushes) never count as payments.
 *
 * @param localDay      local payments whose paid_at falls on the day.
 * @param localKnownIds pey transaction ids recorded locally on any day.
 * @param peyTxs        every transaction pey lists for the API key.
 */
export function reconcile(
  day: string,
  localDay: readonly LocalPaymentRef[],
  localKnownIds: ReadonlySet<string>,
  peyTxs: readonly PeyTransaction[],
): Reconciliation {
  const peyById = new Map(peyTxs.map((t) => [t.id, t]));
  const result: Reconciliation = { matchedCount: 0, missingLocally: [], missingInPey: [], amountMismatches: [], cashCount: 0 };

  for (const p of localDay) {
    if (p.source === "CASH" || p.peyTransactionId === null) {
      result.cashCount += 1;
      continue;
    }
    const tx = peyById.get(p.peyTransactionId);
    if (!tx || tx.status !== "PAID") {
      result.missingInPey.push({ ...p, peyStatus: tx?.status ?? null });
    } else if (!peyCents(tx).includes(p.amountCents)) {
      result.amountMismatches.push({ ...p, peyAmountCents: tx.amountCents });
    } else {
      result.matchedCount += 1;
    }
  }

  for (const tx of peyTxs) {
    if (tx.status !== "PAID") continue;
    const paidAt = peyPaidAt(tx);
    if (!paidAt || businessDay(paidAt) !== day) continue;
    if (localKnownIds.has(tx.id)) continue;
    result.missingLocally.push({ transactionId: tx.id, amountCents: tx.amountCents, paidAt });
  }
  result.missingLocally.sort((a, b) => (a.paidAt?.getTime() ?? 0) - (b.paidAt?.getTime() ?? 0));
  return result;
}

// ---------- daily close ----------

export type PeyLister = Pick<PeyClient, "listTransactions">;

/** Page cap for the close: 20 × 80 transactions is far beyond one business. */
export const CLOSE_MAX_PEY_PAGES = 20;

export interface OverpaymentLine {
  jobId: number;
  clientName: string;
  overpaymentCents: number;
  /** true when the whole payment arrived after the job was paid off (rule 4). */
  afterPaidOff: boolean;
  paidAt: Date;
}

export interface OrphanLine {
  peyTransactionId: string | null;
  amountCents: number;
  paidAt: Date;
}

export interface WebhookErrorLine {
  webhookId: string;
  type: string | null;
  /** Category only: the stored error text can quote the payload (payer bank data), so it never leaves. */
  reason: "INVALID_PAYLOAD" | "PROCESSING_FAILED";
  receivedAt: Date;
}

export interface DailyCloseView {
  day: string;
  /** Business day of `now`: pending and overdue figures are as of this moment, not as of `day`. */
  asOf: string;
  paymentCount: number;
  collectedBySource: Partial<Record<PaymentSource, number>>;
  collectedCents: number;
  overpaymentCents: number;
  overpayments: OverpaymentLine[];
  orphanCount: number;
  orphanCents: number;
  orphans: OrphanLine[];
  webhookErrors: WebhookErrorLine[];
  pendingCents: number;
  debtorCount: number;
  overdue: DebtorView[];
  /** Overdue jobs plus ACTIVE jobs due today: candidates for a reminder that VencIA never sends. */
  reminders: DebtorView[];
  reconciliation: ({ available: true } & Reconciliation) | { available: false; reason: string };
}

function dayBounds(day: string) {
  return {
    start: sql`(${day}::date::timestamp AT TIME ZONE 'America/Mexico_City')`,
    end: sql`((${day}::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City')`,
  };
}

function peyUnavailableReason(err: unknown): string {
  if (err instanceof PeyApiError && err.status === 429) return "pey limitó las consultas por ahora; intenta de nuevo en unos minutos.";
  if (err instanceof PeyApiError && (err.status === 401 || err.status === 403)) return "pey rechazó la llave de la API.";
  return "pey no respondió como se esperaba; intenta de nuevo más tarde.";
}

/**
 * Close of one Mexico City day: what came in (by source), overpayments, orphans, webhook errors,
 * what is still owed (as of now) and the reconciliation against pey. pey being down or not
 * configured never fails the close: the reconciliation is just marked unavailable.
 */
export async function dailyClose(
  db: Db,
  day: string,
  opts: { now?: Date; pey?: PeyLister | null } = {},
): Promise<DailyCloseView> {
  const now = opts.now ?? new Date();
  const { start, end } = dayBounds(day);
  const rows = await db
    .select({ p: payments, clientName: clients.name })
    .from(payments)
    .leftJoin(jobs, eq(jobs.id, payments.jobId))
    .leftJoin(clients, eq(clients.id, jobs.clientId))
    .where(and(gte(payments.paidAt, start), lt(payments.paidAt, end)))
    .orderBy(asc(payments.paidAt), asc(payments.id));

  const collectedBySource: DailyCloseView["collectedBySource"] = {};
  const overpayments: OverpaymentLine[] = [];
  const orphans: OrphanLine[] = [];
  for (const { p, clientName } of rows) {
    collectedBySource[p.source] = (collectedBySource[p.source] ?? 0) + p.amountCents;
    if (p.kind === "ORPHAN") {
      orphans.push({ peyTransactionId: p.peyTransactionId, amountCents: p.amountCents, paidAt: p.paidAt });
    } else if (p.overpaymentCents > 0 && p.jobId !== null) {
      overpayments.push({
        jobId: p.jobId,
        clientName: clientName ?? "",
        overpaymentCents: p.overpaymentCents,
        afterPaidOff: (p.kind as PaymentKind) === "OVERPAYMENT",
        paidAt: p.paidAt,
      });
    }
  }

  const errorRows = await db
    .select()
    .from(webhookEvents)
    .where(and(isNotNull(webhookEvents.error), gte(webhookEvents.receivedAt, start), lt(webhookEvents.receivedAt, end)))
    .orderBy(asc(webhookEvents.receivedAt));

  const debtors = await whoOwesMe(db, now);
  const today = businessDay(now);
  const overdue = debtors.filter((d) => d.daysOverdue > 0);
  const reminders = debtors.filter((d) => d.daysOverdue > 0 || (d.status === "ACTIVE" && d.dueOn === today));

  let reconciliation: DailyCloseView["reconciliation"];
  if (!opts.pey) {
    reconciliation = { available: false, reason: "Falta configurar la llave de pey en el servidor." };
  } else {
    try {
      const peyTxs = await opts.pey.listTransactions({ maxPages: CLOSE_MAX_PEY_PAGES });
      const paidOnDay = peyTxs.filter((t) => t.status === "PAID").map((t) => t.id);
      const known = paidOnDay.length
        ? await db
            .select({ id: payments.peyTransactionId })
            .from(payments)
            .where(inArray(payments.peyTransactionId, paidOnDay))
        : [];
      const localDay: LocalPaymentRef[] = rows.map(({ p }) => ({
        paymentId: p.id,
        jobId: p.jobId,
        peyTransactionId: p.peyTransactionId,
        source: p.source,
        amountCents: p.amountCents,
        paidAt: p.paidAt,
      }));
      reconciliation = {
        available: true,
        ...reconcile(day, localDay, new Set(known.map((k) => k.id).filter((id): id is string => id !== null)), peyTxs),
      };
    } catch (err) {
      console.warn(`daily close: pey reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
      reconciliation = { available: false, reason: peyUnavailableReason(err) };
    }
  }

  return {
    day,
    asOf: today,
    paymentCount: rows.length,
    collectedBySource,
    collectedCents: rows.reduce((s, r) => s + r.p.amountCents, 0),
    overpaymentCents: rows.reduce((s, r) => s + (r.p.kind === "ORPHAN" ? 0 : r.p.overpaymentCents), 0),
    overpayments,
    orphanCount: orphans.length,
    orphanCents: orphans.reduce((s, o) => s + o.amountCents, 0),
    orphans,
    webhookErrors: errorRows.map((e) => ({
      webhookId: e.webhookId,
      type: e.type,
      reason: e.error?.startsWith("invalid payload") ? "INVALID_PAYLOAD" : "PROCESSING_FAILED",
      receivedAt: e.receivedAt,
    })),
    pendingCents: debtors.reduce((s, d) => s + d.balanceCents, 0),
    debtorCount: debtors.length,
    overdue,
    reminders,
    reconciliation,
  };
}
