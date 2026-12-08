/**
 * Read-only queries behind the MCP read tools. No writes here.
 * T07 completes whoOwesMe and dailyClose (reconciliation against pey's transactions, tests with
 * seeded data); this is the base they build on.
 */
import { and, asc, desc, eq, gte, ilike, inArray, lt, sql } from "drizzle-orm";
import { businessDay } from "@/lib/dates";
import { clients, jobs, payments, pushCharges } from "@/lib/db/schema";
import { balanceCents, isOverdue, paidCents, type JobStatus } from "@/lib/ledger";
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
      overdue: isOverdue({ ...ledgerJob, dueOn: job.dueOn }, today),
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
  balanceCents: number;
  dueOn: string | null;
  daysOverdue: number;
  lastPaymentAt: Date | null;
}

function daysBetween(fromIsoDay: string, toIsoDay: string): number {
  return Math.round((Date.parse(`${toIsoDay}T00:00:00Z`) - Date.parse(`${fromIsoDay}T00:00:00Z`)) / 86_400_000);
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
  const today = businessDay(now);
  return views
    .filter((v) => v.balanceCents > 0)
    .map((v) => ({
      jobId: v.id,
      clientName: v.clientName,
      description: v.description,
      balanceCents: v.balanceCents,
      dueOn: v.dueOn,
      daysOverdue: v.dueOn && v.dueOn < today ? daysBetween(v.dueOn, today) : 0,
      lastPaymentAt: v.payments.length > 0 ? v.payments[v.payments.length - 1].paidAt : null,
    }));
}

export interface DailyCloseView {
  day: string;
  collectedBySource: Record<string, number>;
  collectedCents: number;
  overpaymentCents: number;
  orphanCount: number;
  orphanCents: number;
  pendingCents: number;
  overdueCount: number;
}

/** Local totals for one Mexico City day. Reconciliation against pey arrives in T07. */
export async function dailyClose(db: Db, day: string, now = new Date()): Promise<DailyCloseView> {
  const start = sql`(${day}::date::timestamp AT TIME ZONE 'America/Mexico_City')`;
  const end = sql`((${day}::date + 1)::timestamp AT TIME ZONE 'America/Mexico_City')`;
  const rows = await db
    .select()
    .from(payments)
    .where(and(gte(payments.paidAt, start), lt(payments.paidAt, end)));
  const collectedBySource: Record<string, number> = {};
  let overpaymentCents = 0;
  let orphanCount = 0;
  let orphanCents = 0;
  for (const p of rows) {
    collectedBySource[p.source] = (collectedBySource[p.source] ?? 0) + p.amountCents;
    overpaymentCents += p.overpaymentCents;
    if (p.kind === "ORPHAN") {
      orphanCount += 1;
      orphanCents += p.amountCents;
    }
  }
  const debtors = await whoOwesMe(db, now);
  return {
    day,
    collectedBySource,
    collectedCents: rows.reduce((s, p) => s + p.amountCents, 0),
    overpaymentCents,
    orphanCount,
    orphanCents,
    pendingCents: debtors.reduce((s, d) => s + d.balanceCents, 0),
    overdueCount: debtors.filter((d) => d.daysOverdue > 0).length,
  };
}
