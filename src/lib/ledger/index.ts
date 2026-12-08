// VencIA money rules. Pure module: no database, no clock, no network.
// All amounts are integer cents.

export type JobStatus = "AWAITING_DEPOSIT" | "ACTIVE" | "PAID_OFF" | "CANCELED";
export type PaymentKind = "DEPOSIT" | "INSTALLMENT" | "BALANCE" | "OVERPAYMENT" | "ORPHAN";
export type PaymentSource = "CODI_QR" | "CODI_PUSH" | "CASH";

/** A payment already recorded for a job: just enough to compute the balance and spot duplicates. */
export interface RecordedPayment {
  peyTransactionId: string | null;
  appliedCents: number;
}

export interface LedgerJob {
  totalCents: number;
  depositCents: number;
  status: JobStatus;
  payments: readonly RecordedPayment[];
}

export interface IncomingPayment {
  /** null only for cash payments. */
  peyTransactionId: string | null;
  source: PaymentSource;
  amountCents: number;
  /** true when the payment answers the "charge balance" push sent at delivery. */
  isBalanceCharge?: boolean;
}

export type PaymentResult =
  | {
      duplicate: false;
      kind: PaymentKind;
      /** Job status after the payment; null for an orphan payment. */
      newStatus: JobStatus | null;
      amountCents: number;
      appliedCents: number;
      overpaymentCents: number;
      balanceAfterCents: number;
    }
  | { duplicate: true; kind: null; newStatus: null };

export function paidCents(job: Pick<LedgerJob, "payments">): number {
  return job.payments.reduce((sum, p) => sum + p.appliedCents, 0);
}

/** Balance = total − sum of the applied part of every payment. Never negative. */
export function balanceCents(job: Pick<LedgerJob, "totalCents" | "payments">): number {
  return Math.max(0, job.totalCents - paidCents(job));
}

/** Overdue = due_on < today, balance > 0 and status ACTIVE. Dates are "YYYY-MM-DD" in Mexico City. */
export function isOverdue(job: LedgerJob & { dueOn: string | null }, today: string): boolean {
  return job.status === "ACTIVE" && job.dueOn !== null && job.dueOn < today && balanceCents(job) > 0;
}

/** Whole days between due_on and today when the job is overdue (isOverdue); 0 otherwise. */
export function daysOverdue(job: LedgerJob & { dueOn: string | null }, today: string): number {
  if (!isOverdue(job, today) || job.dueOn === null) return 0;
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${job.dueOn}T00:00:00Z`)) / 86_400_000);
}

function assertCents(n: number, field: string) {
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`${field} must be a positive integer amount of cents (got ${n})`);
  }
}

/**
 * Classifies a payment and returns the job status it leads to.
 *
 * @param job     the matched job, or null when the payment can't be matched (rule 5).
 * @param payment the incoming payment.
 * @param known   pey transaction ids already recorded anywhere, orphans included (rule 6).
 */
export function applyPayment(
  job: LedgerJob | null,
  payment: IncomingPayment,
  known: ReadonlySet<string> = new Set(),
): PaymentResult {
  assertCents(payment.amountCents, "amountCents");

  // Rule 6: a transaction that is already recorded has no effect.
  const txId = payment.peyTransactionId;
  if (txId !== null && (known.has(txId) || job?.payments.some((p) => p.peyTransactionId === txId))) {
    return { duplicate: true, kind: null, newStatus: null };
  }

  const amount = payment.amountCents;

  // Rule 5: orphan.
  if (job === null) {
    return {
      duplicate: false,
      kind: "ORPHAN",
      newStatus: null,
      amountCents: amount,
      appliedCents: 0,
      overpaymentCents: amount,
      balanceAfterCents: 0,
    };
  }

  assertCents(job.totalCents, "totalCents");
  const balanceBefore = balanceCents(job);

  // Rule 4: payment to a job that is paid off (or canceled, or has no balance) is all overpayment.
  if (job.status === "PAID_OFF" || job.status === "CANCELED" || balanceBefore === 0) {
    return {
      duplicate: false,
      kind: "OVERPAYMENT",
      newStatus: job.status === "CANCELED" ? "CANCELED" : "PAID_OFF",
      amountCents: amount,
      appliedCents: 0,
      overpaymentCents: amount,
      balanceAfterCents: balanceBefore,
    };
  }

  // Rule 3: apply up to a zero balance; the remainder is overpayment.
  const applied = Math.min(amount, balanceBefore);
  const balanceAfter = balanceBefore - applied;
  const paidAfter = paidCents(job) + applied;

  let kind: PaymentKind;
  let newStatus: JobStatus;
  if (job.status === "AWAITING_DEPOSIT") {
    // Rule 1: while the deposit is pending, every payment counts toward it.
    kind = "DEPOSIT";
    newStatus = paidAfter >= job.depositCents ? "ACTIVE" : "AWAITING_DEPOSIT";
  } else {
    // Rule 2: afterwards, installments (BALANCE when it answers the balance push).
    kind = payment.isBalanceCharge ? "BALANCE" : "INSTALLMENT";
    newStatus = "ACTIVE";
  }
  if (balanceAfter === 0) newStatus = "PAID_OFF";

  return {
    duplicate: false,
    kind,
    newStatus,
    amountCents: amount,
    appliedCents: applied,
    overpaymentCents: amount - applied,
    balanceAfterCents: balanceAfter,
  };
}
