// T08: the public view of a job shows the numbers and nothing private. Fictitious data only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clients, jobs, payments } from "@/lib/db/schema";
import { createPublicJobHandler, getPublicJob, isPublicToken, qrDataUrl } from "@/lib/jobs/public";
import type { Db } from "@/lib/payments/webhook";
import { createTestDb } from "./helpers/db";

const NOW = new Date("2026-12-08T18:00:00Z"); // 12:00 of the 8th in Mexico City
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const PAID_OFF_TOKEN = "zYxWvUtSrQpOnMlKjIhGfEdCbA543210";
const FAKE_CLABE = "999999999999999999";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  const [c] = await db.insert(clients).values({ name: "Ana Ficticia", phone10: "5500000001" }).returning();
  const [j] = await db
    .insert(jobs)
    .values({
      clientId: c.id,
      description: "Apartado de evento: 200 paletas",
      totalCents: 100_000,
      depositCents: 30_000,
      dueOn: "2026-12-07",
      status: "ACTIVE",
      peyQrId: "ABCDEF0123",
      qrString: "QR-STRING-FICTICIO",
      qrPngB64: "iVBORw0KGgo=",
      numRef: "7654321",
      publicToken: TOKEN,
      idempotencyKey: "k1",
    })
    .returning();
  const raw = { metadata: { clabe: FAKE_CLABE, trackingKey: "RASTREO-FICTICIO" } };
  await db.insert(payments).values([
    { jobId: j.id, peyTransactionId: "TX-SECRET-1", source: "CODI_QR", kind: "DEPOSIT", amountCents: 30_000, appliedCents: 30_000, paidAt: new Date("2026-12-01T16:00:00Z"), rawJson: raw },
    { jobId: j.id, peyTransactionId: "TX-SECRET-2", source: "CODI_QR", kind: "INSTALLMENT", amountCents: 25_050, appliedCents: 25_050, paidAt: new Date("2026-12-05T16:00:00Z"), rawJson: raw },
  ]);

  const [j2] = await db
    .insert(jobs)
    .values({
      clientId: c.id,
      description: "Pastel ficticio",
      totalCents: 10_000,
      depositCents: 0,
      status: "PAID_OFF",
      qrPngB64: "data:image/png;base64,iVBORw0KGgo=",
      publicToken: PAID_OFF_TOKEN,
      idempotencyKey: "k2",
    })
    .returning();
  await db.insert(payments).values({
    jobId: j2.id,
    peyTransactionId: "TX-SECRET-3",
    source: "CODI_QR",
    kind: "DEPOSIT",
    amountCents: 12_000,
    appliedCents: 10_000,
    overpaymentCents: 2_000,
    paidAt: new Date("2026-12-06T16:00:00Z"),
  });
});

afterAll(async () => {
  await close();
});

describe("getPublicJob", () => {
  it("shows how much is paid and how much is missing, newest payment first", async () => {
    const job = await getPublicJob(db, TOKEN, NOW);
    expect(job).not.toBeNull();
    const v = job!.view;
    expect(v.balanceCents).toBe(44_950);
    expect(v.progressPct).toBe(55);
    expect(v.overdue).toBe(true);
    expect(v.depositMissing).toBeNull();
    expect(v.payments.map((p) => p.label)).toEqual(["Abono", "Anticipo"]);
    expect(job!.qrDataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
  });

  it("is a whitelist: exact keys, and no client, phone, pey ids, num_ref or payer bank data", async () => {
    const job = await getPublicJob(db, TOKEN, NOW);
    expect(Object.keys(job!.view).sort()).toEqual(
      [
        "balance", "balanceCents", "credit", "deposit", "depositMissing", "description", "dueOn", "overdue",
        "paid", "payments", "progressPct", "status", "statusLabel", "total", "updatedAt",
      ].sort(),
    );
    expect(Object.keys(job!.view.payments[0]).sort()).toEqual(["amount", "id", "label", "paidAt"]);
    const json = JSON.stringify(job);
    for (const secret of ["Ana Ficticia", "5500000001", "TX-SECRET", "ABCDEF0123", "7654321", "QR-STRING", FAKE_CLABE, "RASTREO"]) {
      expect(json).not.toContain(secret);
    }
  });

  it("reports credit in favor and keeps a data: prefix as is", async () => {
    const job = await getPublicJob(db, PAID_OFF_TOKEN, NOW);
    expect(job!.view.status).toBe("PAID_OFF");
    expect(job!.view.balanceCents).toBe(0);
    expect(job!.view.progressPct).toBe(100);
    expect(job!.view.credit).not.toBeNull();
    expect(job!.view.payments[0].label).toMatch(/^Anticipo \(incluye .+ a favor\)$/);
    expect(job!.qrDataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
  });

  it("returns null for unknown or malformed tokens without querying odd input", async () => {
    expect(await getPublicJob(db, "x".repeat(32), NOW)).toBeNull();
    expect(await getPublicJob(db, "../../etc", NOW)).toBeNull();
    expect(isPublicToken("short")).toBe(false);
    expect(qrDataUrl(null)).toBeNull();
    expect(qrDataUrl("  ")).toBeNull();
  });
});

describe("GET /api/trabajos/[token]", () => {
  const GET = createPublicJobHandler({ getDb: () => db, now: () => NOW });
  const call = (token: string) => GET(new Request(`https://vencia.test/api/trabajos/${token}`), { params: Promise.resolve({ token }) });

  it("returns the live view without the QR image, never cached", async () => {
    const res = await call(TOKEN);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.balanceCents).toBe(44_950);
    expect(JSON.stringify(body)).not.toContain("iVBORw0KGgo");
    expect(JSON.stringify(body)).not.toContain(FAKE_CLABE);
  });

  it("answers 404 in Spanish for an unknown token", async () => {
    const res = await call("nope");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "No encontramos este trabajo." });
  });
});
