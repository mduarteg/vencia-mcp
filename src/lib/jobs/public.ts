/**
 * Public view of one job, for /t/[token], the demo on / and GET /api/trabajos/[token].
 *
 * It is an explicit whitelist: no client name, phone, pey ids, num_ref or raw_json (which holds
 * the payer's bank data). Everything a person reads arrives already formatted in es-MX on the
 * server, so the browser never re-formats money or dates (no ICU or hydration differences).
 */
import { asc, eq } from "drizzle-orm";
import { businessDay } from "@/lib/dates";
import { jobs, payments } from "@/lib/db/schema";
import { formatDateTime, formatDay, formatMxn } from "@/lib/format";
import { balanceCents, isOverdue, paidCents, type JobStatus, type PaymentKind } from "@/lib/ledger";
import type { Db } from "@/lib/payments/webhook";

/** Tokens are randomBytes(24) in base64url (32 chars); accept a little slack, nothing else. */
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
export function isPublicToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export interface PublicPayment {
  id: number;
  /** "7 dic 2026, 10:00 a.m." */
  paidAt: string;
  amount: string;
  label: string;
}

export interface PublicJobView {
  description: string;
  status: JobStatus;
  statusLabel: string;
  total: string;
  paid: string;
  balance: string;
  balanceCents: number;
  /** 0–100, applied payments over total. */
  progressPct: number;
  deposit: string | null;
  /** Still missing to reach the deposit, while the job awaits it. */
  depositMissing: string | null;
  dueOn: string | null;
  overdue: boolean;
  /** Overpayment kept as credit in favor of the client (rule 3/4), if any. */
  credit: string | null;
  /** Newest first. */
  payments: PublicPayment[];
  updatedAt: string;
}

export interface PublicJob {
  view: PublicJobView;
  /** data: URL of pey's QR image, or null. Only the page uses it; polling never sends it. */
  qrDataUrl: string | null;
}

const STATUS_LABELS: Record<JobStatus, string> = {
  AWAITING_DEPOSIT: "Esperando anticipo",
  ACTIVE: "En curso",
  PAID_OFF: "Liquidado",
  CANCELED: "Cancelado",
};

const KIND_LABELS: Record<PaymentKind, string> = {
  DEPOSIT: "Anticipo",
  INSTALLMENT: "Abono",
  BALANCE: "Pago del saldo",
  OVERPAYMENT: "Pago de más (saldo a favor)",
  ORPHAN: "Pago",
};

export function qrDataUrl(b64: string | null): string | null {
  const raw = b64?.trim();
  if (!raw) return null;
  return raw.startsWith("data:") ? raw : `data:image/png;base64,${raw}`;
}

export async function getPublicJob(db: Db, token: string, now = new Date()): Promise<PublicJob | null> {
  if (!isPublicToken(token)) return null;
  const [job] = await db.select().from(jobs).where(eq(jobs.publicToken, token)).limit(1);
  if (!job) return null;
  const rows = await db
    .select({
      id: payments.id,
      kind: payments.kind,
      amountCents: payments.amountCents,
      appliedCents: payments.appliedCents,
      overpaymentCents: payments.overpaymentCents,
      paidAt: payments.paidAt,
    })
    .from(payments)
    .where(eq(payments.jobId, job.id))
    .orderBy(asc(payments.paidAt), asc(payments.id));

  const ledgerJob = { totalCents: job.totalCents, depositCents: job.depositCents, status: job.status, payments: rows.map((r) => ({ peyTransactionId: null, appliedCents: r.appliedCents })) };
  const paid = paidCents(ledgerJob);
  const balance = balanceCents(ledgerJob);
  const credit = rows.reduce((s, r) => s + r.overpaymentCents, 0);
  const awaiting = job.status === "AWAITING_DEPOSIT";

  return {
    view: {
      description: job.description,
      status: job.status,
      statusLabel: STATUS_LABELS[job.status],
      total: formatMxn(job.totalCents),
      paid: formatMxn(paid),
      balance: formatMxn(balance),
      balanceCents: balance,
      progressPct: Math.min(100, Math.floor((paid * 100) / job.totalCents)),
      deposit: job.depositCents > 0 ? formatMxn(job.depositCents) : null,
      depositMissing: awaiting && job.depositCents > paid ? formatMxn(job.depositCents - paid) : null,
      dueOn: job.dueOn ? formatDay(job.dueOn) : null,
      overdue: isOverdue({ ...ledgerJob, dueOn: job.dueOn }, businessDay(now)),
      credit: credit > 0 ? formatMxn(credit) : null,
      payments: rows
        .map((r) => ({
          id: r.id,
          paidAt: formatDateTime(r.paidAt),
          amount: formatMxn(r.amountCents),
          label:
            r.kind !== "OVERPAYMENT" && r.overpaymentCents > 0
              ? `${KIND_LABELS[r.kind]} (incluye ${formatMxn(r.overpaymentCents)} a favor)`
              : KIND_LABELS[r.kind],
        }))
        .reverse(),
      updatedAt: formatDateTime(now),
    },
    qrDataUrl: qrDataUrl(job.qrPngB64),
  };
}

const NO_STORE = { "Cache-Control": "no-store" };

/** GET /api/trabajos/[token]: the live numbers, without the QR image. */
export function createPublicJobHandler(deps: { getDb: () => Db; now?: () => Date }) {
  return async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }): Promise<Response> {
    const { token } = await ctx.params;
    try {
      const job = await getPublicJob(deps.getDb(), token, deps.now?.() ?? new Date());
      if (!job) return Response.json({ error: "No encontramos este trabajo." }, { status: 404, headers: NO_STORE });
      return Response.json(job.view, { headers: NO_STORE });
    } catch (err) {
      console.error(`public job lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      return Response.json({ error: "No pudimos cargar el trabajo. Intenta de nuevo." }, { status: 500, headers: NO_STORE });
    }
  };
}
