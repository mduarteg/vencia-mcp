import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { Webhook } from "standardwebhooks";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { clients, jobs, payments, pushCharges, webhookEvents } from "@/lib/db/schema";
import { createPeyWebhookHandler, type Db, type WebhookDeps } from "@/lib/payments/webhook";
import { describeWebhookForProbe } from "@/lib/pey/webhook";

const SECRET = `whsec_${Buffer.from("vencia-test-secret-not-real-0001").toString("base64")}`;

// Payloads from https://docs.pey.mx/en/docs/webhooks/codi/qr/ and /codi/pn/ (placeholder values),
// with externalMetadata carrying the key VencIA writes instead of the doc's sample order data.
const QR_DOC_EXAMPLE = {
  amount: 150,
  apiKeyId: "01M3QMMR6X9CBVDY1SF3G8QWNW",
  bankAccountId: "01JBAVWE4NS5TGXHWGMX3KH23Q",
  codiQrId: "35a13c183a",
  concept: "(dev) Order 345",
  datePaid: 1790724818,
  metadata: {
    clabe: "000000000000000000",
    bankCode: 40012,
    accountType: 40,
    description: "(dev) Order 345",
    trackingKey: "0192191042",
    externalMetadata: { job_id: "1" },
  },
  numRef: "34567",
  transactionId: "01M3QR8H0RH0XBCKYYD242YXNV",
  type: "codi.qr.payment_received",
};

const PUSH_DOC_EXAMPLE = {
  amount: 100,
  apiKeyId: "01M3QMMR6X9CBVDY1SF3G8QWNW",
  bankAccountId: "01JBAVWE4NS5TGXHWGMX3KH23Q",
  concept: "(dev) Order 45",
  datePaid: 1790724758,
  metadata: {
    clabe: "000000000000000000",
    bankCode: 40012,
    accountType: 40,
    description: "(dev) Order 45",
    trackingKey: "0192191042",
    externalMetadata: {},
  },
  numRef: "4567",
  transactionId: "01M3QR5E7XHXMNZDEPFH3JAWS0",
  type: "codi.pn.payment_received",
};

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
    sql`TRUNCATE webhook_events, payments, push_charges, jobs, clients RESTART IDENTITY CASCADE`,
  );
});

let seq = 0;
function signedRequest(
  payload: unknown,
  opts: { webhookId?: string; secret?: string; body?: string; timestamp?: Date; headers?: Record<string, string> } = {},
) {
  const body = opts.body ?? JSON.stringify(payload);
  const webhookId = opts.webhookId ?? `msg_test_${++seq}`;
  const timestamp = opts.timestamp ?? new Date();
  const signature = new Webhook(opts.secret ?? SECRET).sign(webhookId, timestamp, JSON.stringify(payload));
  return new Request("http://localhost/api/pey/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
      "webhook-signature": signature,
      ...opts.headers,
    },
    body,
  });
}

function handler(deps: WebhookDeps = {}, secret: string | null = SECRET) {
  return createPeyWebhookHandler({ getDb: () => db, getSecret: () => secret ?? undefined, ...deps });
}

async function seedJob(over: Partial<typeof jobs.$inferInsert> = {}) {
  const [client] = await db.insert(clients).values({ name: "Paletería La Demo" }).returning();
  const [job] = await db
    .insert(jobs)
    .values({
      clientId: client.id,
      description: "Apartado de evento",
      totalCents: 100_000,
      depositCents: 20_000,
      peyQrId: "35a13c183a",
      numRef: "34567",
      publicToken: `tok_${++seq}`,
      idempotencyKey: `idem_${seq}`,
      ...over,
    })
    .returning();
  return job;
}

async function counts() {
  const [p] = await db.select({ n: sql<number>`count(*)::int` }).from(payments);
  const [w] = await db.select({ n: sql<number>`count(*)::int` }).from(webhookEvents);
  return { payments: p.n, events: w.n };
}

async function jobRow(id: number) {
  const [j] = await db.select().from(jobs).where(eq(jobs.id, id));
  return j;
}

describe("POST /api/pey/webhook: signature", () => {
  it("rejects a signature made with another secret with 401 and writes nothing", async () => {
    await seedJob();
    const other = `whsec_${Buffer.from("some-other-secret-value-00000000").toString("base64")}`;
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { secret: other }));
    expect(res.status).toBe(401);
    expect(await counts()).toEqual({ payments: 0, events: 0 });
  });

  it("rejects a tampered body (signature computed over the original raw bytes)", async () => {
    await seedJob();
    const tampered = JSON.stringify({ ...QR_DOC_EXAMPLE, amount: 999_999 });
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { body: tampered }));
    expect(res.status).toBe(401);
    expect(await counts()).toEqual({ payments: 0, events: 0 });
  });

  it("rejects the same JSON re-serialized with different whitespace", async () => {
    await seedJob();
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { body: JSON.stringify(QR_DOC_EXAMPLE, null, 2) }));
    expect(res.status).toBe(401);
  });

  it("rejects missing signature headers", async () => {
    const req = new Request("http://localhost/api/pey/webhook", {
      method: "POST",
      body: JSON.stringify(QR_DOC_EXAMPLE),
    });
    const res = await handler()(req);
    expect(res.status).toBe(401);
    expect(await counts()).toEqual({ payments: 0, events: 0 });
  });

  it("rejects a stale timestamp (replay outside the 5-minute window)", async () => {
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { timestamp: new Date(Date.now() - 10 * 60_000) }));
    expect(res.status).toBe(401);
  });

  it("refuses every event when PEY_WEBHOOK_SECRET is not set", async () => {
    const res = await handler({}, null)(signedRequest(QR_DOC_EXAMPLE));
    expect(res.status).toBe(500);
    expect(await counts()).toEqual({ payments: 0, events: 0 });
  });
});

describe("POST /api/pey/webhook: doc payloads", () => {
  it("records the QR doc example as a deposit matched by codiQrId", async () => {
    const job = await seedJob();
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_qr_1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "recorded" });

    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({
      jobId: job.id,
      peyTransactionId: "01M3QR8H0RH0XBCKYYD242YXNV",
      source: "CODI_QR",
      kind: "DEPOSIT",
      amountCents: 15_000,
      appliedCents: 15_000,
      overpaymentCents: 0,
    });
    expect(p.paidAt.getTime()).toBe(1790724818 * 1000);
    // 150 of a 200 deposit: still waiting.
    expect((await jobRow(job.id)).status).toBe("AWAITING_DEPOSIT");

    const [ev] = await db.select().from(webhookEvents);
    expect(ev).toMatchObject({ webhookId: "msg_qr_1", type: "codi.qr.payment_received", error: null });
    expect(ev.processedAt).not.toBeNull();
  });

  it("records the push doc example as the BALANCE payment and pays off the job", async () => {
    const job = await seedJob({ status: "ACTIVE", totalCents: 30_000, depositCents: 20_000 });
    await db.insert(payments).values({
      jobId: job.id,
      peyTransactionId: "01PREVIOUSDEPOSIT000000000",
      source: "CODI_QR",
      kind: "DEPOSIT",
      amountCents: 20_000,
      appliedCents: 20_000,
      paidAt: new Date(),
    });
    const [charge] = await db
      .insert(pushCharges)
      .values({ jobId: job.id, amountCents: 10_000, peyTransactionId: "01M3QR5E7XHXMNZDEPFH3JAWS0", codiId: "0".repeat(20) })
      .returning();

    const res = await handler()(signedRequest(PUSH_DOC_EXAMPLE));
    expect(res.status).toBe(200);

    const [p] = await db.select().from(payments).where(eq(payments.peyTransactionId, PUSH_DOC_EXAMPLE.transactionId));
    expect(p).toMatchObject({ jobId: job.id, source: "CODI_PUSH", kind: "BALANCE", amountCents: 10_000, appliedCents: 10_000 });
    const after = await jobRow(job.id);
    expect(after.status).toBe("PAID_OFF");
    expect(after.paidOffAt).not.toBeNull();
    const [c] = await db.select().from(pushCharges).where(eq(pushCharges.id, charge.id));
    expect(c.status).toBe("PAID");
  });

  it("records an unmatched push as an orphan", async () => {
    const res = await handler()(signedRequest(PUSH_DOC_EXAMPLE));
    expect(res.status).toBe(200);
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ jobId: null, kind: "ORPHAN", source: "CODI_PUSH", amountCents: 10_000, overpaymentCents: 10_000 });
  });
});

describe("POST /api/pey/webhook: idempotency", () => {
  it("a repeated webhook-id returns 200 and has no effect", async () => {
    const job = await seedJob();
    const first = await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_dup" }));
    expect(first.status).toBe(200);
    const before = { counts: await counts(), job: await jobRow(job.id) };

    const second = await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_dup" }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, status: "duplicate_event" });
    expect(await counts()).toEqual(before.counts);
    expect(await jobRow(job.id)).toEqual(before.job);
  });

  it("the same transactionId under a new webhook-id is not recorded twice", async () => {
    await seedJob();
    await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_a" }));
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_b" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "duplicate_transaction" });
    expect((await counts()).payments).toBe(1);
  });

  it("an orphan transaction repeated under a new webhook-id is not recorded twice", async () => {
    await handler()(signedRequest(PUSH_DOC_EXAMPLE, { webhookId: "msg_o1" }));
    await handler()(signedRequest(PUSH_DOC_EXAMPLE, { webhookId: "msg_o2" }));
    expect((await counts()).payments).toBe(1);
  });

  it("an event stored but never processed (crash mid-way) is processed on retry", async () => {
    const job = await seedJob();
    await db.insert(webhookEvents).values({ webhookId: "msg_retry", type: QR_DOC_EXAMPLE.type, error: "boom" });
    const res = await handler()(signedRequest(QR_DOC_EXAMPLE, { webhookId: "msg_retry" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "recorded" });
    const [p] = await db.select().from(payments);
    expect(p.jobId).toBe(job.id);
    const [ev] = await db.select().from(webhookEvents);
    expect(ev.error).toBeNull();
    expect(ev.processedAt).not.toBeNull();
  });

  it("two payments to the same QR settle the deposit and then count as installments", async () => {
    const job = await seedJob();
    await handler()(signedRequest({ ...QR_DOC_EXAMPLE, transactionId: "01TXA00000000000000000000A", amount: 150 }));
    await handler()(signedRequest({ ...QR_DOC_EXAMPLE, transactionId: "01TXB00000000000000000000B", amount: 100 }));
    await handler()(signedRequest({ ...QR_DOC_EXAMPLE, transactionId: "01TXC00000000000000000000C", amount: 50 }));
    const rows = await db.select({ kind: payments.kind }).from(payments).orderBy(payments.id);
    expect(rows.map((r) => r.kind)).toEqual(["DEPOSIT", "DEPOSIT", "INSTALLMENT"]);
    expect((await jobRow(job.id)).status).toBe("ACTIVE");
  });
});

describe("POST /api/pey/webhook: matching fallbacks", () => {
  it("falls back to GET /transaction payableId when codiQrId matches no job", async () => {
    const job = await seedJob({ peyQrId: "QR-FROM-CREATE", numRef: null });
    const lookupPayableId = vi.fn(async () => "QR-FROM-CREATE");
    const payload = { ...QR_DOC_EXAMPLE, metadata: { externalMetadata: {} } };
    await handler({ lookupPayableId })(signedRequest(payload));
    expect(lookupPayableId).toHaveBeenCalledWith(QR_DOC_EXAMPLE.transactionId);
    const [p] = await db.select().from(payments);
    expect(p.jobId).toBe(job.id);
  });

  it("does not call pey when codiQrId already matches", async () => {
    await seedJob();
    const lookupPayableId = vi.fn(async () => undefined);
    await handler({ lookupPayableId })(signedRequest(QR_DOC_EXAMPLE));
    expect(lookupPayableId).not.toHaveBeenCalled();
  });

  it("survives a failing payableId lookup and falls back to metadata job_id", async () => {
    const job = await seedJob({ peyQrId: "OTHER", numRef: null });
    const lookupPayableId = vi.fn(async () => {
      throw new Error("pey down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await handler({ lookupPayableId })(
      signedRequest({ ...QR_DOC_EXAMPLE, metadata: { externalMetadata: { job_id: String(job.id) } } }),
    );
    warn.mockRestore();
    expect(res.status).toBe(200);
    const [p] = await db.select().from(payments);
    expect(p.jobId).toBe(job.id);
  });

  it("falls back to numRef only when exactly one job has it", async () => {
    const job = await seedJob({ peyQrId: "OTHER-1", numRef: "34567" });
    const payload = { ...QR_DOC_EXAMPLE, metadata: { externalMetadata: {} } };
    await handler()(signedRequest(payload));
    expect((await db.select().from(payments))[0].jobId).toBe(job.id);

    await seedJob({ peyQrId: "OTHER-2", numRef: "34567" });
    await handler()(signedRequest({ ...payload, transactionId: "01TXNUMREF0000000000000000" }));
    const orphan = await db.select().from(payments).where(eq(payments.peyTransactionId, "01TXNUMREF0000000000000000"));
    expect(orphan[0]).toMatchObject({ jobId: null, kind: "ORPHAN" });
  });

  it("still records a QR payment with null optional fields and no codiQrId", async () => {
    const job = await seedJob({ peyQrId: "OTHER", numRef: null });
    const { codiQrId: _omit, bankAccountId: _b, ...rest } = QR_DOC_EXAMPLE;
    void _omit;
    void _b;
    const payload = { ...rest, concept: null, numRef: null, metadata: { externalMetadata: { job_id: job.id } } };
    const res = await handler()(signedRequest(payload));
    expect(await res.json()).toEqual({ ok: true, status: "recorded" });
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ jobId: job.id, kind: "DEPOSIT" });

    await handler()(signedRequest({ ...rest, transactionId: "01TXNULLMETA00000000000000", metadata: null, numRef: null }));
    const orphan = await db.select().from(payments).where(eq(payments.peyTransactionId, "01TXNULLMETA00000000000000"));
    expect(orphan[0]).toMatchObject({ jobId: null, kind: "ORPHAN" });
  });

  it("records a QR payment that matches nothing as an orphan", async () => {
    const res = await handler()(signedRequest({ ...QR_DOC_EXAMPLE, metadata: { externalMetadata: {} } }));
    expect(res.status).toBe(200);
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ jobId: null, kind: "ORPHAN", amountCents: 15_000 });
  });
});

describe("POST /api/pey/webhook: other events", () => {
  it("stores and acknowledges an event type with no ledger effect", async () => {
    const res = await handler()(signedRequest({ type: "payment_link.status_updated", status: "paid" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "ignored" });
    expect(await counts()).toEqual({ payments: 0, events: 1 });
  });

  it("acknowledges a malformed payment payload but keeps the error for the daily close", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handler()(signedRequest({ ...QR_DOC_EXAMPLE, amount: "150" }));
    err.mockRestore();
    expect(res.status).toBe(200);
    const [ev] = await db.select().from(webhookEvents);
    expect(ev.error).toMatch(/amount/);
    expect((await counts()).payments).toBe(0);
  });
});

describe("describeWebhookForProbe", () => {
  it("logs ids, our own metadata and field types, never payer values", () => {
    const line = describeWebhookForProbe("msg_1", {
      type: "codi.qr.payment_received",
      codiQrId: "QR1",
      transactionId: "T1",
      numRef: "1234567",
      amount: 0.01,
      metadata: { externalMetadata: { job_id: 7 }, payerName: "Persona Ficticia", payerAccount: "000000000000000000" },
    });
    expect(line).not.toContain("Persona Ficticia");
    expect(line).not.toContain("000000000000000000");
    const parsed = JSON.parse(line);
    expect(parsed.identity).toMatchObject({ codiQrId: "QR1", transactionId: "T1", numRef: "1234567" });
    expect(parsed.externalMetadata).toEqual({ job_id: 7 });
    expect(parsed.shape["metadata.payerName"]).toBe("string");
    expect(parsed.shape["metadata.externalMetadata.job_id"]).toBe("number");
  });
});
