import { describe, expect, it } from "vitest";
import {
  applyPayment,
  balanceCents,
  isOverdue,
  type IncomingPayment,
  type LedgerJob,
  type PaymentResult,
} from "@/lib/ledger";

// Fictitious job: a 500.00 MXN cake with a 200.00 MXN deposit.
function job(over: Partial<LedgerJob> = {}): LedgerJob {
  return { totalCents: 50_000, depositCents: 20_000, status: "AWAITING_DEPOSIT", payments: [], ...over };
}

let n = 0;
function payment(amountCents: number, over: Partial<IncomingPayment> = {}): IncomingPayment {
  return { peyTransactionId: `tx-${++n}`, source: "CODI_QR", amountCents, ...over };
}

/** Applies a payment and returns the updated job, as the database layer would. */
function apply(j: LedgerJob, p: IncomingPayment) {
  const r = applyPayment(j, p);
  if (r.duplicate) return { r, j };
  checkInvariants(r);
  const next: LedgerJob = {
    ...j,
    status: r.newStatus ?? j.status,
    payments: [...j.payments, { peyTransactionId: p.peyTransactionId, appliedCents: r.appliedCents }],
  };
  expect(balanceCents(next)).toBe(r.balanceAfterCents);
  return { r, j: next };
}

function checkInvariants(r: PaymentResult) {
  if (r.duplicate) return;
  expect(r.appliedCents + r.overpaymentCents).toBe(r.amountCents);
  expect(r.appliedCents).toBeGreaterThanOrEqual(0);
  expect(r.overpaymentCents).toBeGreaterThanOrEqual(0);
  expect(r.balanceAfterCents).toBeGreaterThanOrEqual(0);
}

describe("ledger: money rules", () => {
  it("partial deposit: keeps waiting and the next payment is also a deposit", () => {
    let { r, j } = apply(job(), payment(5_000));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "AWAITING_DEPOSIT", balanceAfterCents: 45_000 });

    ({ r, j } = apply(j, payment(15_000)));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "ACTIVE", balanceAfterCents: 30_000 });
    expect(j.status).toBe("ACTIVE");
  });

  it("exact deposit: job becomes ACTIVE", () => {
    const { r } = apply(job(), payment(20_000));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "ACTIVE", appliedCents: 20_000, overpaymentCents: 0 });
  });

  it("deposit above the requested amount (below the total): DEPOSIT and ACTIVE", () => {
    const { r } = apply(job(), payment(30_000));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "ACTIVE", balanceAfterCents: 20_000 });
  });

  it("installments: payments after the deposit are INSTALLMENT", () => {
    let { j } = apply(job(), payment(20_000));
    let r;
    ({ r, j } = apply(j, payment(10_000)));
    expect(r).toMatchObject({ kind: "INSTALLMENT", newStatus: "ACTIVE", balanceAfterCents: 20_000 });
    ({ r, j } = apply(j, payment(1)));
    expect(r).toMatchObject({ kind: "INSTALLMENT", newStatus: "ACTIVE", balanceAfterCents: 19_999 });
  });

  it("payoff: the installment that brings the balance to 0 marks the job PAID_OFF", () => {
    const { j } = apply(job(), payment(20_000));
    const { r } = apply(j, payment(30_000));
    expect(r).toMatchObject({ kind: "INSTALLMENT", newStatus: "PAID_OFF", balanceAfterCents: 0, overpaymentCents: 0 });
  });

  it("payoff through the balance push: kind BALANCE", () => {
    const { j } = apply(job(), payment(20_000));
    const { r } = apply(j, payment(30_000, { source: "CODI_PUSH", isBalanceCharge: true }));
    expect(r).toMatchObject({ kind: "BALANCE", newStatus: "PAID_OFF", balanceAfterCents: 0 });
  });

  it("payoff with a single payment for the total: DEPOSIT and PAID_OFF", () => {
    const { r } = apply(job(), payment(50_000));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "PAID_OFF", overpaymentCents: 0 });
  });

  it("overpayment: applies up to 0 and records the rest as overpayment", () => {
    const { j } = apply(job(), payment(20_000));
    const { r } = apply(j, payment(35_000));
    expect(r).toMatchObject({
      kind: "INSTALLMENT",
      newStatus: "PAID_OFF",
      amountCents: 35_000,
      appliedCents: 30_000,
      overpaymentCents: 5_000,
      balanceAfterCents: 0,
    });
  });

  it("overpayment on the first payment (above the total)", () => {
    const { r } = apply(job(), payment(60_000));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "PAID_OFF", appliedCents: 50_000, overpaymentCents: 10_000 });
  });

  it("payment after payoff: all OVERPAYMENT and the job stays PAID_OFF", () => {
    const { j } = apply(job(), payment(50_000));
    expect(j.status).toBe("PAID_OFF");
    const { r } = apply(j, payment(1));
    expect(r).toMatchObject({ kind: "OVERPAYMENT", newStatus: "PAID_OFF", appliedCents: 0, overpaymentCents: 1 });
  });

  it("payment to a CANCELED job: OVERPAYMENT and the job stays CANCELED", () => {
    const { r } = apply(job({ status: "CANCELED" }), payment(1_000));
    expect(r).toMatchObject({ kind: "OVERPAYMENT", newStatus: "CANCELED", overpaymentCents: 1_000 });
  });

  it("orphan: no job, kind ORPHAN and no status", () => {
    const r = applyPayment(null, payment(1));
    checkInvariants(r);
    expect(r).toMatchObject({ duplicate: false, kind: "ORPHAN", newStatus: null, overpaymentCents: 1 });
  });

  it("duplicate webhook: the same transaction has no effect", () => {
    const p = payment(20_000);
    const { j } = apply(job(), p);
    expect(applyPayment(j, p)).toEqual({ duplicate: true, kind: null, newStatus: null });
    expect(balanceCents(j)).toBe(30_000);
  });

  it("duplicate orphan webhook: detected through the known transactions", () => {
    const p = payment(1);
    expect(applyPayment(null, p).duplicate).toBe(false);
    expect(applyPayment(null, p, new Set([p.peyTransactionId!])).duplicate).toBe(true);
  });

  it("cash payments without a transaction id are not duplicates", () => {
    const { j } = apply(job(), payment(20_000, { peyTransactionId: null, source: "CASH" }));
    const { r } = apply(j, payment(10_000, { peyTransactionId: null, source: "CASH" }));
    expect(r).toMatchObject({ duplicate: false, kind: "INSTALLMENT", balanceAfterCents: 20_000 });
  });

  it("rejects non-integer, zero or negative amounts", () => {
    for (const m of [0, -1, 1.5, Number.NaN]) {
      expect(() => applyPayment(job(), payment(m))).toThrow();
    }
  });

  it("job without a deposit: the first payment activates it", () => {
    const { r } = apply(job({ depositCents: 0 }), payment(1));
    expect(r).toMatchObject({ kind: "DEPOSIT", newStatus: "ACTIVE" });
  });
});

describe("ledger: overdue", () => {
  const base = job({ status: "ACTIVE", payments: [{ peyTransactionId: "a", appliedCents: 20_000 }] });
  it("due_on < today, balance > 0 and ACTIVE", () => {
    expect(isOverdue({ ...base, dueOn: "2026-12-04" }, "2026-12-05")).toBe(true);
    expect(isOverdue({ ...base, dueOn: "2026-12-05" }, "2026-12-05")).toBe(false);
    expect(isOverdue({ ...base, dueOn: null }, "2026-12-05")).toBe(false);
    expect(isOverdue({ ...base, status: "PAID_OFF", dueOn: "2026-12-01" }, "2026-12-05")).toBe(false);
  });
});
