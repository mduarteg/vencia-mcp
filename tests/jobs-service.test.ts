import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { auditLog, clients, jobs, payments, pushCharges } from "@/lib/db/schema";
import {
  chargeBalance,
  createJob,
  idempotencyKeyFor,
  JobServiceError,
  toConcept,
  type CreateJobInput,
  type JobServiceDeps,
} from "@/lib/jobs/service";
import { processPeyWebhook, type Db } from "@/lib/payments/webhook";
import { PeyApiError, PeyResponseError, type PeyClient } from "@/lib/pey/client";

// Obviously fake phone numbers: the repo is public.
const PHONE = "5500000001";
const OTHER_PHONE = "5500000002";
const NOW = new Date("2026-12-07T18:00:00Z"); // 12:00 in Mexico City

let pg: PGlite;
let db: Db;

beforeAll(async () => {
  pg = new PGlite();
  const pgDb = drizzle(pg, { schema });
  await migrate(pgDb, { migrationsFolder: "drizzle" });
  db = pgDb as unknown as Db;
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE audit_log, webhook_events, payments, push_charges, jobs, clients RESTART IDENTITY CASCADE`,
  );
});

let qrSeq = 0;
let txSeq = 0;
function mockPey() {
  return {
    createQr: vi.fn(async () => ({
      id: `qr${String(++qrSeq).padStart(8, "0")}`,
      qrString: `codi-qr-string-${qrSeq}`,
      qrImage: "iVBORw0KGgo=",
    })),
    sendPush: vi.fn(async () => ({
      transactionId: `01TESTPUSH${String(++txSeq).padStart(16, "0")}`,
      codiId: String(txSeq).padStart(20, "0"),
    })),
  } satisfies Pick<PeyClient, "createQr" | "sendPush">;
}

function deps(pey: ReturnType<typeof mockPey>, now: Date = NOW): JobServiceDeps {
  return { db, pey, actor: "owner", now: () => now };
}

const INPUT: CreateJobInput = {
  clientName: "Ana Ejemplo",
  phone10: PHONE,
  description: "Apartado de evento: 200 paletas",
  totalCents: 120_000,
  depositCents: 40_000,
  dueOn: "2026-12-12",
};

async function auditRows() {
  return db.select().from(auditLog).orderBy(auditLog.id);
}

async function count(table: typeof jobs | typeof clients | typeof pushCharges) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table);
  return r.n;
}

describe("createJob", () => {
  it("creates the QR (free amount, no expiration, job id in metadata and numRef) and stores the job", async () => {
    const pey = mockPey();
    const { job, client, created } = await createJob(deps(pey), INPUT);

    expect(created).toBe(true);
    expect(pey.createQr).toHaveBeenCalledTimes(1);
    expect(pey.createQr).toHaveBeenCalledWith({
      amountCents: 0,
      expirationSeconds: 0,
      concept: "Apartado de evento: 200 paletas",
      numRef: String(job.id),
      generateImage: true,
      metadata: { job_id: job.id },
    });
    expect(job).toMatchObject({
      clientId: client.id,
      totalCents: 120_000,
      depositCents: 40_000,
      dueOn: "2026-12-12",
      status: "AWAITING_DEPOSIT",
      peyQrId: `qr${String(qrSeq).padStart(8, "0")}`,
      qrString: `codi-qr-string-${qrSeq}`,
      qrPngB64: "iVBORw0KGgo=",
      numRef: String(job.id),
    });
    expect(job.publicToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(job.idempotencyKey).toBe(idempotencyKeyFor(INPUT.clientName, INPUT.description, 120_000, "2026-12-07"));
    expect(client).toMatchObject({ name: "Ana Ejemplo", phone10: PHONE });

    const [a] = await auditRows();
    expect(a).toMatchObject({ actor: "owner", action: "create_job", result: "ok" });
    expect(a.payloadJson).toMatchObject({ phone: "•••0001", jobId: job.id });
    expect(JSON.stringify(a.payloadJson)).not.toContain(PHONE);
    expect(JSON.stringify(a.payloadJson)).not.toContain("iVBORw0KGgo");
  });

  it("a second identical call the same day does not duplicate the job nor create another QR", async () => {
    const pey = mockPey();
    const first = await createJob(deps(pey), INPUT);
    const second = await createJob(deps(pey, new Date("2026-12-08T05:59:00Z")), {
      ...INPUT,
      clientName: "  ana   EJEMPLO ",
      description: "apartado de evento:  200 paletas",
    });

    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    expect(second.job.peyQrId).toBe(first.job.peyQrId);
    expect(pey.createQr).toHaveBeenCalledTimes(1);
    expect(await count(jobs)).toBe(1);
    expect(await count(clients)).toBe(1);
    expect((await auditRows()).map((r) => r.result)).toEqual(["ok", "duplicate"]);
  });

  it("two concurrent identical calls create a single job", async () => {
    const pey = mockPey();
    const [a, b] = await Promise.all([createJob(deps(pey), INPUT), createJob(deps(pey), INPUT)]);
    expect(a.job.id).toBe(b.job.id);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(pey.createQr).toHaveBeenCalledTimes(1);
    expect(await count(jobs)).toBe(1);
  });

  it("the same order on another day (Mexico City) is a new job", async () => {
    const pey = mockPey();
    const first = await createJob(deps(pey), INPUT);
    const nextDay = await createJob(deps(pey, new Date("2026-12-08T06:01:00Z")), INPUT);
    expect(nextDay.created).toBe(true);
    expect(nextDay.job.id).not.toBe(first.job.id);
    expect(nextDay.client.id).toBe(first.client.id);
  });

  it("a pey failure leaves no job, audits the error, and a retry succeeds", async () => {
    const pey = mockPey();
    pey.createQr.mockRejectedValueOnce(new PeyApiError(503, "SERVICE_UNAVAILABLE", undefined, "POST /codi/qr → 503"));

    await expect(createJob(deps(pey), INPUT)).rejects.toMatchObject({ code: "QR_FAILED" });
    expect(await count(jobs)).toBe(0);
    expect(await count(clients)).toBe(0);
    const [failed] = await auditRows();
    expect(failed.result).toMatch(/^error: pey QR creation failed/);

    const retry = await createJob(deps(pey), INPUT);
    expect(retry.created).toBe(true);
    expect(await count(jobs)).toBe(1);
    // The failed attempt's job id is never reused, so a lost QR can't point at this job.
    expect(retry.job.id).toBe(2);
  });

  it("rejects invalid input before calling pey, and audits it", async () => {
    const pey = mockPey();
    const bad: Array<Partial<CreateJobInput>> = [
      { clientName: "  " },
      { description: "" },
      { phone10: "55123" },
      { totalCents: 0 },
      { totalCents: 10.5 },
      { depositCents: 130_000 },
      { depositCents: -1 },
      { dueOn: "2026-02-30" },
      { qrExpirationSeconds: 60 },
    ];
    for (const over of bad) {
      await expect(createJob(deps(pey), { ...INPUT, ...over })).rejects.toBeInstanceOf(JobServiceError);
    }
    expect(pey.createQr).not.toHaveBeenCalled();
    expect(await count(jobs)).toBe(0);
    expect((await auditRows()).every((r) => r.result?.startsWith("error:"))).toBe(true);
  });

  it("passes a finite QR expiration through (judges' jobs)", async () => {
    const pey = mockPey();
    await createJob(deps(pey), { ...INPUT, qrExpirationSeconds: 86_400 });
    expect((pey.createQr.mock.calls[0] as unknown[])[0]).toMatchObject({ expirationSeconds: 86_400 });
  });

  it("reuses a client by name, fills a missing phone, and never overwrites a different one", async () => {
    const pey = mockPey();
    const noPhone = await createJob(deps(pey), { ...INPUT, phone10: null, description: "Pedido 1" });
    expect(noPhone.client.phone10).toBeNull();

    const filled = await createJob(deps(pey), { ...INPUT, description: "Pedido 2" });
    expect(filled.client.id).toBe(noPhone.client.id);
    expect(filled.client.phone10).toBe(PHONE);

    const other = await createJob(deps(pey), { ...INPUT, phone10: OTHER_PHONE, description: "Pedido 3" });
    expect(other.client.id).not.toBe(noPhone.client.id);
    const [original] = await db.select().from(clients).where(eq(clients.id, noPhone.client.id));
    expect(original.phone10).toBe(PHONE);

    const byNameOnly = await createJob(deps(pey), { ...INPUT, phone10: undefined, description: "Pedido 4" });
    expect(byNameOnly.client.id).toBe(noPhone.client.id);
  });
});

describe("toConcept", () => {
  it("keeps at most 40 ASCII chars for the bank app", () => {
    expect(toConcept("Pastel de cumpleaños para Begoña — 3 pisos con fresas y crema")).toBe(
      "Pastel de cumpleanos para Begona 3 pisos",
    );
    expect(toConcept("🎉🎉")).toBe("Trabajo");
    expect(toConcept("x".repeat(80))).toHaveLength(40);
  });
});

describe("chargeBalance", () => {
  async function jobWithPayments(appliedCents: number[], over: Partial<CreateJobInput> = {}) {
    const pey = mockPey();
    const { job } = await createJob(deps(pey), { ...INPUT, ...over });
    for (const [i, cents] of appliedCents.entries()) {
      await db.insert(payments).values({
        jobId: job.id,
        peyTransactionId: `01TESTQRPAY${String(job.id).padStart(5, "0")}${String(i).padStart(10, "0")}`,
        source: "CODI_QR",
        kind: i === 0 ? "DEPOSIT" : "INSTALLMENT",
        amountCents: cents,
        appliedCents: cents,
        paidAt: NOW,
      });
    }
    if (appliedCents.length > 0) await db.update(jobs).set({ status: "ACTIVE" }).where(eq(jobs.id, job.id));
    return job;
  }

  it("sends a push for the exact balance with a 3600 s expiration and stores it", async () => {
    const job = await jobWithPayments([40_000, 30_000]);
    const pey = mockPey();
    const res = await chargeBalance(deps(pey), job.id);

    expect(res.alreadySent).toBe(false);
    expect(res.phone).toBe("•••0001");
    expect(pey.sendPush).toHaveBeenCalledWith({
      amountCents: 50_000,
      phone10: PHONE,
      concept: "Apartado de evento: 200 paletas",
      expirationSeconds: 3600,
      numRef: String(job.id),
      metadata: { job_id: job.id, push_charge_id: res.pushCharge.id },
    });
    expect(res.pushCharge).toMatchObject({
      jobId: job.id,
      amountCents: 50_000,
      status: "SENT",
      peyTransactionId: expect.stringMatching(/^01TESTPUSH/),
      codiId: expect.stringMatching(/^\d{20}$/),
    });
    expect(res.pushCharge.expiresAt?.getTime()).toBe(NOW.getTime() + 3600_000);

    const last = (await auditRows()).at(-1)!;
    expect(last).toMatchObject({ action: "charge_balance", result: "ok" });
    expect(JSON.stringify(last.payloadJson)).not.toContain(PHONE);
  });

  it("does not send a second push while one is pending; sends again after it expires", async () => {
    const job = await jobWithPayments([40_000]);
    const pey = mockPey();
    const first = await chargeBalance(deps(pey), job.id);
    const again = await chargeBalance(deps(pey, new Date(NOW.getTime() + 59 * 60_000)), job.id);

    expect(again.alreadySent).toBe(true);
    expect(again.pushCharge.id).toBe(first.pushCharge.id);
    expect(pey.sendPush).toHaveBeenCalledTimes(1);

    const later = await chargeBalance(deps(pey, new Date(NOW.getTime() + 61 * 60_000)), job.id);
    expect(later.alreadySent).toBe(false);
    expect(pey.sendPush).toHaveBeenCalledTimes(2);
  });

  it("two concurrent calls send a single push", async () => {
    const job = await jobWithPayments([40_000]);
    const pey = mockPey();
    const results = await Promise.all([chargeBalance(deps(pey), job.id), chargeBalance(deps(pey), job.id)]);
    expect(pey.sendPush).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.alreadySent)).toHaveLength(1);
    expect(await count(pushCharges)).toBe(1);
  });

  it("a definite rejection from pey frees the reservation", async () => {
    const job = await jobWithPayments([40_000]);
    const pey = mockPey();
    pey.sendPush.mockRejectedValueOnce(new PeyApiError(400, "INVALID_REQUEST", "req_1", "POST /codi/pn → 400"));

    await expect(chargeBalance(deps(pey), job.id)).rejects.toMatchObject({ code: "PUSH_REJECTED" });
    expect(await count(pushCharges)).toBe(0);

    await chargeBalance(deps(pey), job.id);
    expect(pey.sendPush).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["timeout", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })],
    ["network", new TypeError("fetch failed")],
    ["5xx", new PeyApiError(502, undefined, undefined, "POST /codi/pn → 502")],
    ["unreadable answer", new PeyResponseError("POST /codi/pn: unexpected response shape")],
  ])("an ambiguous failure (%s) keeps the reservation and never re-sends within the hour", async (_label, error) => {
    const job = await jobWithPayments([40_000]);
    const pey = mockPey();
    pey.sendPush.mockRejectedValueOnce(error);

    await expect(chargeBalance(deps(pey), job.id)).rejects.toMatchObject({ code: "PUSH_UNCERTAIN" });
    const [kept] = await db.select().from(pushCharges);
    expect(kept).toMatchObject({ status: "SENT", peyTransactionId: null });
    expect((await auditRows()).at(-1)?.result).toMatch(/^uncertain:/);

    const again = await chargeBalance(deps(pey), job.id);
    expect(again.alreadySent).toBe(true);
    expect(pey.sendPush).toHaveBeenCalledTimes(1);
  });

  it("refuses closed jobs, zero balance, missing phone and unknown jobs without calling pey", async () => {
    const pey = mockPey();
    const paidOff = await jobWithPayments([120_000], { description: "Liquidado" });
    await db.update(jobs).set({ status: "PAID_OFF" }).where(eq(jobs.id, paidOff.id));
    const noBalance = await jobWithPayments([120_000], { description: "Sin saldo" });
    const noPhone = await jobWithPayments([], { clientName: "Sin Teléfono", phone10: null, description: "x" });

    await expect(chargeBalance(deps(pey), paidOff.id)).rejects.toMatchObject({ code: "JOB_CLOSED" });
    await expect(chargeBalance(deps(pey), noBalance.id)).rejects.toMatchObject({ code: "NO_BALANCE" });
    await expect(chargeBalance(deps(pey), noPhone.id)).rejects.toMatchObject({ code: "NO_PHONE" });
    await expect(chargeBalance(deps(pey), 9999)).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
    expect(pey.sendPush).not.toHaveBeenCalled();
    expect(await count(pushCharges)).toBe(0);
  });
});

describe("round trip with the webhook (T03)", () => {
  it("QR payments land on the created job and the balance push pays it off", async () => {
    const pey = mockPey();
    const { job } = await createJob(deps(pey), INPUT);
    const qrEvent = (txId: string, amount: number) => ({
      type: "codi.qr.payment_received",
      amount,
      codiQrId: job.peyQrId,
      concept: "Apartado de evento",
      datePaid: Math.floor(NOW.getTime() / 1000),
      numRef: job.numRef,
      transactionId: txId,
      metadata: { externalMetadata: { job_id: String(job.id) } },
    });

    expect(await processPeyWebhook(db, "msg_1", qrEvent("01TESTQRA000000000000000001", 400))).toMatchObject({
      status: "recorded",
      matchedBy: "codi_qr_id",
      kind: "DEPOSIT",
      jobId: job.id,
    });
    expect(await processPeyWebhook(db, "msg_2", qrEvent("01TESTQRA000000000000000002", 300))).toMatchObject({
      kind: "INSTALLMENT",
    });

    const { pushCharge } = await chargeBalance(deps(pey), job.id);
    expect(pushCharge.amountCents).toBe(50_000);

    const res = await processPeyWebhook(db, "msg_3", {
      type: "codi.pn.payment_received",
      amount: 500,
      concept: "Apartado de evento",
      datePaid: Math.floor(NOW.getTime() / 1000) + 60,
      numRef: job.numRef,
      transactionId: pushCharge.peyTransactionId,
      metadata: { externalMetadata: { job_id: String(job.id) } },
    });
    expect(res).toMatchObject({ status: "recorded", matchedBy: "push_charge", kind: "BALANCE" });

    const [after] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(after.status).toBe("PAID_OFF");
    expect(after.paidOffAt).not.toBeNull();
    const [charge] = await db.select().from(pushCharges).where(eq(pushCharges.id, pushCharge.id));
    expect(charge.status).toBe("PAID");
  });
});
