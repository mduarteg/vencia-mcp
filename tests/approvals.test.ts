import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveApproval,
  ApprovalError,
  getApproval,
  JUDGE_DAILY_APPROVALS,
  JUDGE_QR_EXPIRATION_S,
  pesosToCents,
  proposeChargeBalance,
  proposeCreateJob,
  rejectApproval,
  type ApproveDeps,
  type ProposeCreateJobInput,
} from "@/lib/approvals/service";
import { auditLog, clients, confirmations, jobs, payments, pushCharges } from "@/lib/db/schema";
import type { Db } from "@/lib/payments/webhook";
import type { PeyClient } from "@/lib/pey/client";
import { createTestDb, truncateAll } from "./helpers/db";

// Obviously fake phone numbers: the repo is public.
const ALLOWED = "5500000009";
const OTHER = "5500000001";
const NOW = new Date("2026-12-07T18:00:00Z"); // 12:00 in Mexico City

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => truncateAll(db));

let seq = 0;
function mockPey() {
  return {
    createQr: vi.fn(async () => ({ id: `qr${++seq}`, qrString: `codi-${seq}`, qrImage: "iVBORw0KGgo=" })),
    sendPush: vi.fn(async () => ({ transactionId: `01TESTPUSH${String(++seq).padStart(16, "0")}`, codiId: String(seq).padStart(20, "0") })),
  } satisfies Pick<PeyClient, "createQr" | "sendPush">;
}

function deps(pey = mockPey(), now = NOW): ApproveDeps & { pey: ReturnType<typeof mockPey> } {
  return { db, pey, now: () => now, judgePhoneAllowlist: [ALLOWED] };
}

const INPUT: ProposeCreateJobInput = {
  clientName: "Ana Ejemplo",
  phone: "55 0000 0001",
  description: "Apartado de evento: 200 paletas",
  totalPesos: 1200,
  depositPesos: 400,
  dueOn: "2026-12-12",
};

async function count(table: typeof jobs | typeof clients | typeof pushCharges | typeof confirmations) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table);
  return r.n;
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(ApprovalError);
  await p.catch((e: ApprovalError) => expect(e.code).toBe(code));
}

describe("pesosToCents", () => {
  it("converts pesos and refuses more than two decimals", () => {
    expect(pesosToCents(1200, "x")).toBe(120_000);
    expect(pesosToCents(0.01, "x")).toBe(1);
    expect(pesosToCents(19.99, "x")).toBe(1999);
    expect(() => pesosToCents(1.005, "x")).toThrow(ApprovalError);
    expect(() => pesosToCents(Number.NaN, "x")).toThrow(ApprovalError);
  });
});

describe("proposeCreateJob", () => {
  it("stores only a pending confirmation: no job, no client, no pey call", async () => {
    const d = deps();
    const view = await proposeCreateJob(d, "owner", INPUT);

    expect(view.state).toBe("PENDING");
    expect(view.code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(view.expiresAt.getTime() - NOW.getTime()).toBe(600_000);
    expect(view.payload).toEqual({
      clientName: "Ana Ejemplo",
      phone10: OTHER,
      description: "Apartado de evento: 200 paletas",
      totalCents: 120_000,
      depositCents: 40_000,
      dueOn: "2026-12-12",
    });
    expect(await count(jobs)).toBe(0);
    expect(await count(clients)).toBe(0);
    expect(d.pey.createQr).not.toHaveBeenCalled();
    const audits = await db.select().from(auditLog);
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].payloadJson)).not.toContain(OTHER);
  });

  it("validates the input in Spanish", async () => {
    await expectCode(proposeCreateJob(deps(), "owner", { ...INPUT, depositPesos: 2000 }), "INVALID_INPUT");
    await expectCode(proposeCreateJob(deps(), "owner", { ...INPUT, phone: "123" }), "INVALID_INPUT");
    await expectCode(proposeCreateJob(deps(), "owner", { ...INPUT, dueOn: "2026-02-30" }), "INVALID_INPUT");
    expect(await count(confirmations)).toBe(0);
  });

  it("judge: total at most $5 and only allowlisted phones", async () => {
    const small = { ...INPUT, totalPesos: 5, depositPesos: 1, phone: ALLOWED };
    await expectCode(proposeCreateJob(deps(), "judge", { ...small, totalPesos: 5.01 }), "NOT_ALLOWED");
    await expectCode(proposeCreateJob(deps(), "judge", { ...small, phone: OTHER }), "NOT_ALLOWED");
    await expect(proposeCreateJob(deps(), "judge", small)).resolves.toMatchObject({ state: "PENDING" });
    await expect(proposeCreateJob(deps(), "judge", { ...small, phone: null })).resolves.toMatchObject({ state: "PENDING" });
  });
});

describe("approve / reject", () => {
  it("approving creates the job once; the same code can't be approved again", async () => {
    const d = deps();
    const { code } = await proposeCreateJob(d, "owner", INPUT);

    const approved = await approveApproval(d, code, "owner");
    expect(approved.state).toBe("APPROVED");
    expect(approved.result).toMatchObject({ ok: true, created: true, jobId: 1 });
    expect(d.pey.createQr).toHaveBeenCalledTimes(1);
    expect(d.pey.createQr).toHaveBeenCalledWith(expect.objectContaining({ expirationSeconds: 0 }));
    expect(await count(jobs)).toBe(1);

    await expectCode(approveApproval(d, code, "owner"), "ALREADY_DECIDED");
    await expectCode(rejectApproval(d, code, "owner"), "ALREADY_DECIDED");
    expect(d.pey.createQr).toHaveBeenCalledTimes(1);
    expect(await count(jobs)).toBe(1);
  });

  it("two concurrent approvals run the action once", async () => {
    const d = deps();
    const { code } = await proposeCreateJob(d, "owner", INPUT);
    const results = await Promise.allSettled([approveApproval(d, code, "owner"), approveApproval(d, code, "owner")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(d.pey.createQr).toHaveBeenCalledTimes(1);
  });

  it("a rejected code can't be approved afterwards", async () => {
    const d = deps();
    const { code } = await proposeCreateJob(d, "owner", INPUT);
    expect((await rejectApproval(d, code, "owner")).state).toBe("REJECTED");
    await expectCode(approveApproval(d, code, "owner"), "ALREADY_DECIDED");
    expect(d.pey.createQr).not.toHaveBeenCalled();
    expect(await count(jobs)).toBe(0);
  });

  it("an expired code can't be approved nor rejected", async () => {
    const { code } = await proposeCreateJob(deps(), "owner", INPUT);
    const later = deps(mockPey(), new Date(NOW.getTime() + 600_000));
    expect((await getApproval(later, code))?.state).toBe("EXPIRED");
    await expectCode(approveApproval(later, code, "owner"), "EXPIRED");
    await expectCode(rejectApproval(later, code, "owner"), "EXPIRED");
    expect(later.pey.createQr).not.toHaveBeenCalled();
  });

  it("unknown codes and codes proposed by the owner are off limits for the judge", async () => {
    const d = deps();
    await expectCode(approveApproval(d, "nope", "owner"), "NOT_FOUND");
    const { code } = await proposeCreateJob(d, "owner", INPUT);
    await expectCode(approveApproval(d, code, "judge"), "NOT_ALLOWED");
    expect((await getApproval(d, code))?.state).toBe("PENDING");
  });

  it("a failure after the claim burns the code and records the error", async () => {
    const d = deps();
    d.pey.createQr.mockRejectedValueOnce(new Error("boom"));
    const { code } = await proposeCreateJob(d, "owner", INPUT);
    const view = await approveApproval(d, code, "owner");
    expect(view.state).toBe("APPROVED");
    expect(view.result).toMatchObject({ ok: false });
    expect(await count(jobs)).toBe(0);
    await expectCode(approveApproval(d, code, "owner"), "ALREADY_DECIDED");
  });

  it("judge jobs get a finite QR (24 h)", async () => {
    const d = deps();
    const { code } = await proposeCreateJob(d, "judge", { ...INPUT, totalPesos: 0.12, depositPesos: 0.04, phone: ALLOWED });
    await approveApproval(d, code, "judge");
    expect(d.pey.createQr).toHaveBeenCalledWith(expect.objectContaining({ expirationSeconds: JUDGE_QR_EXPIRATION_S }));
  });

  it(`judge: at most ${JUDGE_DAILY_APPROVALS} approvals per Mexico City day`, async () => {
    const d = deps();
    for (let i = 0; i < JUDGE_DAILY_APPROVALS; i++) {
      const { code } = await proposeCreateJob(d, "judge", { ...INPUT, description: `Trabajo ${i}`, totalPesos: 1, depositPesos: 0, phone: null });
      await approveApproval(d, code, "judge");
    }
    const { code } = await proposeCreateJob(d, "judge", { ...INPUT, description: "uno más", totalPesos: 1, depositPesos: 0, phone: null });
    await expectCode(approveApproval(d, code, "judge"), "LIMIT_REACHED");
    expect((await getApproval(d, code))?.state).toBe("PENDING");

    // Next day in Mexico City (06:00 UTC = 00:00 CDMX).
    const tomorrow = deps(mockPey(), new Date("2026-12-08T06:00:00Z"));
    const fresh = await proposeCreateJob(tomorrow, "judge", { ...INPUT, description: "mañana", totalPesos: 1, depositPesos: 0, phone: null });
    await expect(approveApproval(tomorrow, fresh.code, "judge")).resolves.toMatchObject({ state: "APPROVED" });
  });
});

describe("charge balance proposals", () => {
  async function seedJob(phone: string | null, totalPesos: number, actor: "owner" | "judge" = "owner") {
    const d = deps();
    const { code } = await proposeCreateJob(d, actor, { ...INPUT, phone, totalPesos, depositPesos: 0 });
    const view = await approveApproval(d, code, actor);
    return (view.result as { jobId: number }).jobId;
  }

  it("proposes the exact balance and sends the push only after approval", async () => {
    const jobId = await seedJob(OTHER, 1200);
    const d = deps();
    const view = await proposeChargeBalance(d, "owner", jobId);
    expect(view.payload).toMatchObject({ jobId, amountCents: 120_000, phone: "•••0001" });
    expect(JSON.stringify(view.payload)).not.toContain(OTHER);
    expect(d.pey.sendPush).not.toHaveBeenCalled();
    expect(await count(pushCharges)).toBe(0);

    const approved = await approveApproval(d, view.code, "owner");
    expect(approved.result).toMatchObject({ ok: true, amountCents: 120_000, phone: "•••0001", alreadySent: false });
    expect(d.pey.sendPush).toHaveBeenCalledTimes(1);
    expect(d.pey.sendPush).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 120_000, phone10: OTHER, expirationSeconds: 3600 }));
  });

  it("if a payment arrives between proposal and approval, nothing is sent", async () => {
    const jobId = await seedJob(OTHER, 1200);
    const d = deps();
    const view = await proposeChargeBalance(d, "owner", jobId);
    await db.insert(payments).values({
      jobId,
      peyTransactionId: "01TESTQR0000000000000000001",
      source: "CODI_QR",
      kind: "DEPOSIT",
      amountCents: 10_000,
      appliedCents: 10_000,
      paidAt: NOW,
    });
    const approved = await approveApproval(d, view.code, "owner");
    expect(approved.result).toMatchObject({ ok: false });
    expect(d.pey.sendPush).not.toHaveBeenCalled();
  });

  it("refuses jobs without phone or without balance", async () => {
    const noPhone = await seedJob(null, 100);
    await expectCode(proposeChargeBalance(deps(), "owner", noPhone), "INVALID_INPUT");
    await expectCode(proposeChargeBalance(deps(), "owner", 999), "NOT_FOUND");
    const paid = await seedJob(OTHER, 1);
    await db.update(jobs).set({ status: "PAID_OFF" }).where(eq(jobs.id, paid));
    await expectCode(proposeChargeBalance(deps(), "owner", paid), "INVALID_INPUT");
  });

  it("judge: push only to allowlisted phones and at most $5", async () => {
    const ownerJob = await seedJob(OTHER, 1);
    await expectCode(proposeChargeBalance(deps(), "judge", ownerJob), "NOT_ALLOWED");
    const bigJob = await seedJob(ALLOWED, 1200);
    await expectCode(proposeChargeBalance(deps(), "judge", bigJob), "NOT_ALLOWED");

    const judgeJob = await seedJob(ALLOWED, 0.12, "judge");
    const d = deps();
    const view = await proposeChargeBalance(d, "judge", judgeJob);
    await approveApproval(d, view.code, "judge");
    expect(d.pey.sendPush).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 12, phone10: ALLOWED }));
  });

  it("judge limits also apply when the judge approves at the page, even if the allowlist changed", async () => {
    const judgeJob = await seedJob(ALLOWED, 0.12, "judge");
    const view = await proposeChargeBalance(deps(), "judge", judgeJob);
    const changed = { ...deps(), judgePhoneAllowlist: [] };
    const approved = await approveApproval(changed, view.code, "judge");
    expect(approved.result).toMatchObject({ ok: false });
    expect(changed.pey.sendPush).not.toHaveBeenCalled();
  });
});
