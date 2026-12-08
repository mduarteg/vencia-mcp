// T07: who owes me and the daily close, with seeded data. Every name is fictitious; no phones.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clients, jobs, payments, webhookEvents } from "@/lib/db/schema";
import { formatDay } from "@/lib/format";
import type { JobStatus, PaymentKind, PaymentSource } from "@/lib/ledger";
import { runTool } from "@/lib/mcp/server";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import type { ToolContext } from "@/lib/mcp/types";
import type { Db } from "@/lib/payments/webhook";
import { PeyApiError, type PeyTransaction } from "@/lib/pey/client";
import { dailyClose, findJobs, reconcile, whoOwesMe, type LocalPaymentRef, type PeyLister } from "@/lib/reports";
import { createTestDb } from "./helpers/db";

const BASE = "https://vencia.test";
// Tuesday 8 Dec 2026, 01:00 in Mexico City: "today" is 2026-12-08 and the close is for the 7th.
const NOW = new Date("2026-12-08T07:00:00Z");
const DAY = "2026-12-07";

/** Mexico City wall clock (UTC−6, no DST) → Date. */
const cdmx = (isoLocal: string) => new Date(`${isoLocal}-06:00`);
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

let db: Db;
let close: () => Promise<void>;
const ids: Record<string, number> = {};

async function seedJob(
  key: string,
  clientName: string,
  job: { totalCents: number; depositCents: number; status: JobStatus; dueOn: string | null },
) {
  const [c] = await db.insert(clients).values({ name: clientName }).returning();
  const [j] = await db
    .insert(jobs)
    .values({
      clientId: c.id,
      description: `Pedido de ${clientName}`,
      ...job,
      publicToken: `tok-${key}`,
      idempotencyKey: `key-${key}`,
    })
    .returning();
  ids[key] = j.id;
}

async function seedPayment(
  jobKey: string | null,
  p: { tx: string | null; source?: PaymentSource; kind: PaymentKind; amount: number; applied: number; paidAt: Date },
) {
  await db.insert(payments).values({
    jobId: jobKey ? ids[jobKey] : null,
    peyTransactionId: p.tx,
    source: p.source ?? "CODI_QR",
    kind: p.kind,
    amountCents: p.amount,
    appliedCents: p.applied,
    overpaymentCents: p.amount - p.applied,
    paidAt: p.paidAt,
  });
}

function tx(id: string, status: "PAID" | "PENDING", amountCents: number, paidAt?: Date): PeyTransaction {
  return {
    id,
    status,
    amount: amountCents / 100,
    amountCents,
    payableType: "API_CODI_QR",
    // Payer data pey really returns; it must never reach the close.
    description: "PAGADOR FICTICIO",
    metadata: { clabe: "000000000000000000", trackingKey: "RASTREO-FICTICIO" },
    dateCreated: unix(paidAt ?? cdmx("2026-12-07T09:00:00")),
    ...(paidAt && { datePaid: unix(paidAt) }),
  } as PeyTransaction;
}

// pey's view of the API key, newest first.
const PEY_TXS: PeyTransaction[] = [
  tx("TX-X1", "PAID", 700, cdmx("2026-12-07T15:00:00")), // paid in pey, not in VencIA
  tx("TX-X3", "PENDING", 900), // rejected push: never a payment
  tx("TX-O1", "PAID", 15_000, cdmx("2026-12-07T12:00:00")),
  tx("TX-E1", "PAID", 35_100, cdmx("2026-12-07T23:30:00")), // amount differs from VencIA
  tx("TX-A2", "PAID", 20_000, cdmx("2026-12-07T00:10:00")),
  tx("TX-D1", "PAID", 10_000, cdmx("2026-12-07T00:00:30")), // VencIA stamped it 23:30 of the 6th
  tx("TX-X2", "PAID", 4_200, cdmx("2026-12-06T10:00:00")), // other day: not reported for the 7th
  tx("TX-A1", "PAID", 30_000, cdmx("2026-12-01T10:00:00")),
  // TX-B3 is missing on purpose: VencIA has it, pey doesn't list it.
];

const fakePey = (txs = PEY_TXS): PeyLister => ({ listTransactions: vi.fn(async () => txs) });

beforeAll(async () => {
  process.env.PUBLIC_BASE_URL = BASE;
  ({ db, close } = await createTestDb());

  // A: active, due the 4th → 4 days overdue. Deposit, installment at 00:10 and a cash payment on the 7th.
  await seedJob("A", "Ana Ficticia", { totalCents: 100_000, depositCents: 30_000, status: "ACTIVE", dueOn: "2026-12-04" });
  await seedPayment("A", { tx: "TX-A1", kind: "DEPOSIT", amount: 30_000, applied: 30_000, paidAt: cdmx("2026-12-01T10:00:00") });
  await seedPayment("A", { tx: "TX-A2", kind: "INSTALLMENT", amount: 20_000, applied: 20_000, paidAt: cdmx("2026-12-07T00:10:00") });
  await seedPayment("A", { tx: null, source: "CASH", kind: "INSTALLMENT", amount: 5_000, applied: 5_000, paidAt: cdmx("2026-12-07T13:00:00") });

  // B: paid off, then paid again on the 7th (rule 4: payment after paying off).
  await seedJob("B", "Beto Ficticio", { totalCents: 50_000, depositCents: 20_000, status: "PAID_OFF", dueOn: "2026-12-03" });
  await seedPayment("B", { tx: "TX-B1", kind: "DEPOSIT", amount: 20_000, applied: 20_000, paidAt: cdmx("2026-12-02T10:00:00") });
  await seedPayment("B", { tx: "TX-B2", kind: "INSTALLMENT", amount: 30_000, applied: 30_000, paidAt: cdmx("2026-12-05T10:00:00") });
  await seedPayment("B", { tx: "TX-B3", kind: "OVERPAYMENT", amount: 5_000, applied: 0, paidAt: cdmx("2026-12-07T10:00:00") });

  // C: still awaiting its deposit with a past due date → owes, but is NOT overdue.
  await seedJob("C", "Caro Ficticia", { totalCents: 80_000, depositCents: 40_000, status: "AWAITING_DEPOSIT", dueOn: "2026-12-05" });

  // D: active, due the 7th → 1 day overdue; its deposit came at 23:30 of the 6th.
  await seedJob("D", "Dani Ficticio", { totalCents: 20_000, depositCents: 10_000, status: "ACTIVE", dueOn: "2026-12-07" });
  await seedPayment("D", { tx: "TX-D1", kind: "DEPOSIT", amount: 10_000, applied: 10_000, paidAt: cdmx("2026-12-06T23:30:00") });

  // E: paid more than the total at 23:30 of the 7th (05:30 UTC of the 8th): 50.00 overpayment.
  await seedJob("E", "Eli Ficticia", { totalCents: 30_000, depositCents: 10_000, status: "PAID_OFF", dueOn: null });
  await seedPayment("E", { tx: "TX-E1", kind: "DEPOSIT", amount: 35_000, applied: 30_000, paidAt: cdmx("2026-12-07T23:30:00") });

  // F: active, due today (the 8th), nothing paid yet.
  await seedJob("F", "Fer Ficticio", { totalCents: 10_000, depositCents: 0, status: "ACTIVE", dueOn: "2026-12-08" });

  // Orphan payment on the 7th.
  await seedPayment(null, { tx: "TX-O1", kind: "ORPHAN", amount: 15_000, applied: 0, paidAt: cdmx("2026-12-07T12:00:00") });

  // Webhooks of the 7th: one that failed, one fine.
  await db.insert(webhookEvents).values([
    { webhookId: "msg_bad", type: "codi.qr.payment_received", receivedAt: cdmx("2026-12-07T11:00:00"), processedAt: cdmx("2026-12-07T11:00:00"), error: "invalid payload: amount Required" },
    { webhookId: "msg_fail", type: "codi.qr.payment_received", receivedAt: cdmx("2026-12-07T11:30:00"), error: 'Failed query: insert ... params: {"clabe":"999999999999999999"}' },
    { webhookId: "msg_ok", type: "codi.qr.payment_received", receivedAt: cdmx("2026-12-07T12:00:00"), processedAt: cdmx("2026-12-07T12:00:00") },
  ]);
});

afterAll(async () => {
  await close();
});

describe("whoOwesMe", () => {
  it("lists open jobs with balance by due date, with days overdue only for ACTIVE jobs", async () => {
    const debtors = await whoOwesMe(db, NOW);
    expect(debtors.map((d) => [d.clientName, d.status, d.balanceCents, d.dueOn, d.daysOverdue])).toEqual([
      ["Ana Ficticia", "ACTIVE", 45_000, "2026-12-04", 4],
      ["Caro Ficticia", "AWAITING_DEPOSIT", 80_000, "2026-12-05", 0],
      ["Dani Ficticio", "ACTIVE", 10_000, "2026-12-07", 1],
      ["Fer Ficticio", "ACTIVE", 10_000, "2026-12-08", 0],
    ]);
    expect(debtors[0].lastPaymentAt).toEqual(cdmx("2026-12-07T13:00:00"));
    expect(debtors[3].lastPaymentAt).toBeNull();
  });

  it("uses the same overdue rule as ver_trabajo", async () => {
    const [a] = await findJobs(db, { jobId: ids.A }, NOW);
    const [c] = await findJobs(db, { jobId: ids.C }, NOW);
    expect([a.overdue, a.daysOverdue]).toEqual([true, 4]);
    expect([c.overdue, c.daysOverdue]).toEqual([false, 0]);
  });

  it("counts days in Mexico City: at 23:00 of the 7th, D is not overdue yet", async () => {
    const debtors = await whoOwesMe(db, cdmx("2026-12-07T23:00:00"));
    expect(debtors.find((d) => d.jobId === ids.D)?.daysOverdue).toBe(0);
    expect(debtors.find((d) => d.jobId === ids.A)?.daysOverdue).toBe(3);
  });
});

describe("dailyClose", () => {
  it("adds up the Mexico City day, 00:10 and 23:30 included, and leaves out 23:30 of the day before", async () => {
    const c = await dailyClose(db, DAY, { now: NOW, pey: fakePey() });
    expect(c.paymentCount).toBe(5); // A2, cash, B3, O1, E1
    expect(c.collectedCents).toBe(80_000);
    expect(c.collectedBySource).toEqual({ CODI_QR: 75_000, CASH: 5_000 });
    expect(c.asOf).toBe("2026-12-08");
  });

  it("reports overpayments (after paying off or not), orphans and webhook errors", async () => {
    const c = await dailyClose(db, DAY, { now: NOW, pey: fakePey() });
    expect(c.overpaymentCents).toBe(10_000);
    expect(c.overpayments.map((o) => [o.jobId, o.overpaymentCents, o.afterPaidOff])).toEqual([
      [ids.B, 5_000, true],
      [ids.E, 5_000, false],
    ]);
    expect(c.orphanCount).toBe(1);
    expect(c.orphanCents).toBe(15_000);
    expect(c.orphans[0].peyTransactionId).toBe("TX-O1");
    expect(c.webhookErrors.map((e) => [e.webhookId, e.reason])).toEqual([
      ["msg_bad", "INVALID_PAYLOAD"],
      ["msg_fail", "PROCESSING_FAILED"],
    ]);
  });

  it("reports what is owed and overdue as of now, and proposes reminders for overdue and due-today jobs", async () => {
    const c = await dailyClose(db, DAY, { now: NOW, pey: fakePey() });
    expect(c.pendingCents).toBe(145_000);
    expect(c.debtorCount).toBe(4);
    expect(c.overdue.map((d) => d.jobId)).toEqual([ids.A, ids.D]);
    expect(c.reminders.map((d) => d.jobId)).toEqual([ids.A, ids.D, ids.F]);
  });

  it("reconciles against pey and reports the differences on each side", async () => {
    const c = await dailyClose(db, DAY, { now: NOW, pey: fakePey() });
    const r = c.reconciliation;
    if (!r.available) throw new Error("reconciliation should be available");
    expect(r.matchedCount).toBe(2); // A2, O1
    expect(r.cashCount).toBe(1);
    expect(r.missingLocally.map((t) => [t.transactionId, t.amountCents])).toEqual([["TX-X1", 700]]);
    expect(r.missingInPey.map((p) => [p.peyTransactionId, p.peyStatus])).toEqual([["TX-B3", null]]);
    expect(r.amountMismatches.map((p) => [p.peyTransactionId, p.amountCents, p.peyAmountCents])).toEqual([["TX-E1", 35_000, 35_100]]);
  });

  it("closes the day before with its own payments: D1 matches across midnight and nothing else is mixed in", async () => {
    const c = await dailyClose(db, "2026-12-06", { now: NOW, pey: fakePey() });
    expect(c.paymentCount).toBe(1);
    expect(c.collectedCents).toBe(10_000);
    const r = c.reconciliation;
    if (!r.available) throw new Error("reconciliation should be available");
    expect(r.matchedCount).toBe(1);
    expect(r.missingLocally.map((t) => t.transactionId)).toEqual(["TX-X2"]);
    expect(r.missingInPey).toEqual([]);
  });

  it("still closes without pey, or when pey fails, with the reconciliation marked unavailable", async () => {
    const noPey = await dailyClose(db, DAY, { now: NOW, pey: null });
    expect(noPey.collectedCents).toBe(80_000);
    expect(noPey.reconciliation).toEqual({ available: false, reason: expect.stringContaining("llave de pey") });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const limited: PeyLister = {
      listTransactions: vi.fn(async () => {
        throw new PeyApiError(429, "CALL_LIMIT_REACHED", undefined, "GET /transaction/api-key → 429");
      }),
    };
    const failed = await dailyClose(db, DAY, { now: NOW, pey: limited });
    expect(failed.collectedCents).toBe(80_000);
    expect(failed.reconciliation).toEqual({ available: false, reason: expect.stringContaining("limitó") });
    warn.mockRestore();
  });
});

describe("reconcile", () => {
  const local = (over: Partial<LocalPaymentRef>): LocalPaymentRef => ({
    paymentId: 1,
    jobId: 1,
    peyTransactionId: "T1",
    source: "CODI_PUSH",
    amountCents: 1_000,
    paidAt: cdmx("2026-12-07T10:00:00"),
    ...over,
  });

  it("treats a transaction pey still has as PENDING as missing in pey, with its status", () => {
    const r = reconcile(DAY, [local({})], new Set(["T1"]), [tx("T1", "PENDING", 1_000)]);
    expect(r.missingInPey.map((p) => p.peyStatus)).toEqual(["PENDING"]);
    expect(r.matchedCount).toBe(0);
  });

  it("accepts pey's base amount when the total includes a fee", () => {
    const t = { ...tx("T1", "PAID", 1_050, cdmx("2026-12-07T10:00:00")), amountBreakdown: { base: 10, fee: 0.5 } };
    const r = reconcile(DAY, [local({})], new Set(["T1"]), [t]);
    expect(r.matchedCount).toBe(1);
    expect(r.amountMismatches).toEqual([]);
  });
});

describe("MCP tools (T07)", () => {
  const ctx = (pey: PeyLister | null): ToolContext => ({
    user: "owner",
    clientId: "test-client",
    db,
    now: () => NOW,
    judgePhoneAllowlist: [],
    pey,
  });
  const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;

  it("cierre_del_dia: one summary line, then the detail; no payer data from pey", async () => {
    const res = await runTool(tool("cierre_del_dia"), { fecha: DAY }, ctx(fakePey()));
    expect(res.isError).toBeFalsy();
    const text = (res.content[0] as { text: string }).text;
    const [first, ...rest] = text.split("\n");
    expect(first).toBe(
      `Cierre del ${formatDay(DAY)}: cobrado $800.00 en 5 pago(s); te deben $1,450.00 (2 vencido(s)); excedentes $100.00; 1 pago(s) sin trabajo; 3 diferencia(s) con pey.`,
    );
    const detail = rest.join("\n");
    expect(detail).toContain("(pago tras liquidar)");
    expect(detail).toContain("Falta en VencIA: $7.00");
    expect(detail).toContain("Falta en pey (no aparece): $50.00");
    expect(detail).toContain("Monto distinto: VencIA $350.00, pey $351.00");
    expect(detail).toContain("VencIA no los envía");
    expect(detail).toContain(`${BASE}/t/tok-F`);

    const everything = JSON.stringify(res);
    expect(everything).not.toContain("PAGADOR");
    expect(everything).not.toContain("RASTREO");
    expect(everything).not.toContain("000000000000000000");
    expect(everything).not.toContain("999999999999999999"); // stored webhook error text never leaves
    expect(detail).toContain("formato inesperado");
  });

  it("cierre_del_dia without pey says the reconciliation is unavailable", async () => {
    const res = await runTool(tool("cierre_del_dia"), { fecha: DAY }, ctx(null));
    expect(res.isError).toBeFalsy();
    const text = (res.content[0] as { text: string }).text;
    expect(text.split("\n")[0]).toContain("cuadre con pey no disponible");
    expect((res.structuredContent as { cuadre_pey: { disponible: boolean } }).cuadre_pey.disponible).toBe(false);
  });

  it("quien_me_debe: summary line, then one line per job with its status", async () => {
    const res = await runTool(tool("quien_me_debe"), {}, ctx(null));
    const lines = (res.content[0] as { text: string }).text.split("\n");
    expect(lines[0]).toBe("Te deben $1,450.00 en 4 trabajo(s); 2 vencido(s).");
    expect(lines[1]).toMatch(/^- Ana Ficticia: \$450\.00 \(trabajo \d+, activo, entrega .+, 4 día\(s\) vencido, último pago/);
    expect(lines[2]).toContain("esperando anticipo");
    expect(lines[2]).not.toContain("vencido");
  });
});
