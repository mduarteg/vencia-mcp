/**
 * Approvals: "the AI proposes, the person approves".
 *
 * - propose*: called by MCP tools. Validates, applies the judge's limits and inserts ONE row in
 *   `confirmations` (plus audit). It never calls pey and never touches clients, jobs or push_charges.
 * - approve / reject: called only from /aprobar/<code> with a browser session. The claim is a
 *   single UPDATE … WHERE used_at IS NULL AND expires_at > now, committed before anything runs,
 *   so a code is used at most once: approved, rejected or expired codes can't be replayed.
 *   A failure after the claim leaves the code used, with the error in result_json.
 * - Judge limits are enforced here (not only in the tools) whenever the proposer or the approver
 *   is the judge: total and push ≤ JUDGE_MAX_CENTS, finite QR, push only to allowlisted phones,
 *   at most JUDGE_DAILY_APPROVALS approvals per Mexico City day.
 */
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import type { AppUser } from "@/lib/auth/users";
import { randomToken } from "@/lib/crypto";
import { businessDay, isIsoDate } from "@/lib/dates";
import { auditLog, clients, confirmations, jobs, payments } from "@/lib/db/schema";
import { formatMxn } from "@/lib/format";
import { chargeBalance, createJob, JobServiceError, maskPhone, type JobServiceDeps } from "@/lib/jobs/service";
import { balanceCents } from "@/lib/ledger";
import type { Db } from "@/lib/payments/webhook";
import { PUSH_MAX_CENTS, type PeyClient } from "@/lib/pey/client";

export const CONFIRMATION_TTL_S = 10 * 60;
export const JUDGE_MAX_CENTS = 500; // $5.00
export const JUDGE_QR_EXPIRATION_S = 24 * 3600;
export const JUDGE_DAILY_APPROVALS = 20;
export const JUDGE_DAILY_PROPOSALS = 60;

export type ApprovalAction = "create_job" | "charge_balance";
export type ApprovalState = "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";

export type ApprovalErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "NOT_ALLOWED"
  | "LIMIT_REACHED"
  | "EXPIRED"
  | "ALREADY_DECIDED";

/** message is in Spanish: it reaches the person (chat or page). */
export class ApprovalError extends Error {
  override name = "ApprovalError";
  constructor(
    readonly code: ApprovalErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface CreateJobPayload {
  clientName: string;
  phone10: string | null;
  description: string;
  totalCents: number;
  depositCents: number;
  dueOn: string | null;
}

export interface ChargeBalancePayload {
  jobId: number;
  amountCents: number;
  clientName: string;
  description: string;
  /** Masked: the raw phone is read from the client row at approval time. */
  phone: string;
}

export type ApprovalResult =
  | { ok: true; jobId: number; publicToken: string; created: boolean }
  | { ok: true; jobId: number; pushChargeId: number; amountCents: number; phone: string; alreadySent: boolean }
  | { ok: false; error: string };

export interface ApprovalsDeps {
  db: Db;
  now?: () => Date;
  /** 10-digit phones the judge may push to (JUDGE_PHONE_ALLOWLIST). */
  judgePhoneAllowlist?: readonly string[];
}

export interface ApproveDeps extends ApprovalsDeps {
  pey: Pick<PeyClient, "createQr" | "sendPush">;
}

export type ConfirmationRow = typeof confirmations.$inferSelect;

export interface ApprovalView {
  code: string;
  action: ApprovalAction;
  state: ApprovalState;
  proposedBy: string;
  expiresAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  payload: CreateJobPayload | ChargeBalancePayload;
  result: ApprovalResult | null;
}

// ---------- helpers ----------

const PHONE_RE = /^[0-9]{10}$/;

function normalizeText(s: string): string {
  return s.normalize("NFC").trim().replace(/\s+/g, " ");
}

/** Pesos from the model (number) → integer cents. More than 2 decimals is an error, not rounding. */
export function pesosToCents(value: number, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApprovalError("INVALID_INPUT", `${field} debe ser un monto en pesos.`);
  }
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) {
    throw new ApprovalError("INVALID_INPUT", `${field} admite como máximo 2 decimales.`);
  }
  return cents;
}

function stateOf(row: ConfirmationRow, now: Date): ApprovalState {
  if (row.decision === "APPROVED") return "APPROVED";
  if (row.decision === "REJECTED") return "REJECTED";
  return row.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "PENDING";
}

export function toView(row: ConfirmationRow, now: Date): ApprovalView {
  return {
    code: row.code,
    action: row.action as ApprovalAction,
    state: stateOf(row, now),
    proposedBy: row.actor,
    expiresAt: row.expiresAt,
    decidedBy: row.decidedBy,
    decidedAt: row.usedAt,
    payload: row.payloadJson as CreateJobPayload | ChargeBalancePayload,
    result: (row.resultJson as ApprovalResult | null) ?? null,
  };
}

async function audit(db: Db, actor: string, action: string, payload: unknown, result: string): Promise<void> {
  try {
    await db.insert(auditLog).values({ actor, action, payloadJson: payload, result: result.slice(0, 1000) });
  } catch (err) {
    console.error(`audit_log insert failed for ${action}: ${(err as Error).message}`);
  }
}

/** Audit-safe copy of a payload: phones masked. */
function redact(action: string, payload: unknown): unknown {
  if (action === "create_job") {
    const p = payload as CreateJobPayload;
    return { ...p, phone10: maskPhone(p.phone10) };
  }
  return payload;
}

/** Start of the Mexico City business day of `now`, as SQL (for counting today's rows). */
function startOfBusinessDay(now: Date) {
  return sql`(${businessDay(now)}::date::timestamp AT TIME ZONE 'America/Mexico_City')`;
}

async function countJudgeProposalsToday(db: Db, now: Date): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(confirmations)
    .where(and(eq(confirmations.actor, "judge"), gte(confirmations.createdAt, startOfBusinessDay(now))));
  return r.n;
}

async function countJudgeApprovalsToday(db: Db, now: Date): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(confirmations)
    .where(
      and(
        eq(confirmations.decision, "APPROVED"),
        sql`(${confirmations.actor} = 'judge' OR ${confirmations.decidedBy} = 'judge')`,
        gte(confirmations.usedAt, startOfBusinessDay(now)),
      ),
    );
  return r.n;
}

function newCode(): string {
  return randomToken("", 12); // 16 url-safe chars, ~96 bits
}

async function insertProposal(
  deps: ApprovalsDeps,
  actor: AppUser,
  action: ApprovalAction,
  payload: CreateJobPayload | ChargeBalancePayload,
): Promise<ApprovalView> {
  const now = deps.now?.() ?? new Date();
  if (actor === "judge" && (await countJudgeProposalsToday(deps.db, now)) >= JUDGE_DAILY_PROPOSALS) {
    throw new ApprovalError("LIMIT_REACHED", "El usuario jurado llegó al límite de propuestas de hoy. Intenta mañana.");
  }
  const [row] = await deps.db
    .insert(confirmations)
    .values({
      code: newCode(),
      action,
      payloadJson: payload,
      actor,
      expiresAt: new Date(now.getTime() + CONFIRMATION_TTL_S * 1000),
      createdAt: now,
    })
    .returning();
  await audit(deps.db, actor, `propose_${action}`, { code: row.code, ...(redact(action, payload) as object) }, "ok");
  return toView(row, now);
}

// ---------- propose ----------

export interface ProposeCreateJobInput {
  clientName: string;
  phone?: string | null;
  description: string;
  totalPesos: number;
  depositPesos: number;
  dueOn?: string | null;
}

function validateCreatePayload(payload: CreateJobPayload, judge: boolean, allowlist: readonly string[]): void {
  const fail = (m: string) => {
    throw new ApprovalError("INVALID_INPUT", m);
  };
  if (!payload.clientName || payload.clientName.length > 120) fail("El nombre del cliente es obligatorio (máximo 120 caracteres).");
  if (!payload.description || payload.description.length > 500) fail("La descripción es obligatoria (máximo 500 caracteres).");
  if (payload.phone10 !== null && !PHONE_RE.test(payload.phone10)) fail("El teléfono debe tener 10 dígitos.");
  if (payload.totalCents <= 0) fail("El total debe ser mayor que cero.");
  if (payload.totalCents > PUSH_MAX_CENTS) fail("El total no puede pasar de $1,000,000.");
  if (payload.depositCents < 0 || payload.depositCents > payload.totalCents) fail("El anticipo debe estar entre $0 y el total.");
  if (payload.dueOn !== null && !isIsoDate(payload.dueOn)) fail("La fecha de entrega debe tener el formato AAAA-MM-DD.");
  if (judge) {
    if (payload.totalCents > JUDGE_MAX_CENTS) {
      throw new ApprovalError("NOT_ALLOWED", `Con el usuario jurado el total máximo es ${formatMxn(JUDGE_MAX_CENTS)}.`);
    }
    if (payload.phone10 !== null && !allowlist.includes(payload.phone10)) {
      throw new ApprovalError(
        "NOT_ALLOWED",
        "Con el usuario jurado solo se aceptan los teléfonos de prueba autorizados. Omite el teléfono o usa uno autorizado.",
      );
    }
  }
}

export async function proposeCreateJob(
  deps: ApprovalsDeps,
  actor: AppUser,
  input: ProposeCreateJobInput,
): Promise<ApprovalView> {
  const phone = input.phone ? input.phone.replace(/\D/g, "") : "";
  const payload: CreateJobPayload = {
    clientName: normalizeText(input.clientName ?? ""),
    phone10: phone.length > 0 ? phone : null,
    description: normalizeText(input.description ?? ""),
    totalCents: pesosToCents(input.totalPesos, "El total"),
    depositCents: pesosToCents(input.depositPesos ?? 0, "El anticipo"),
    dueOn: input.dueOn ? input.dueOn.trim() : null,
  };
  validateCreatePayload(payload, actor === "judge", deps.judgePhoneAllowlist ?? []);
  return insertProposal(deps, actor, "create_job", payload);
}

async function loadJobForCharge(db: Db, jobId: number) {
  const [job] = await db
    .select({
      id: jobs.id,
      status: jobs.status,
      totalCents: jobs.totalCents,
      description: jobs.description,
      clientName: clients.name,
      phone10: clients.phone10,
    })
    .from(jobs)
    .innerJoin(clients, eq(clients.id, jobs.clientId))
    .where(eq(jobs.id, jobId));
  if (!job) return null;
  const recorded = await db
    .select({ peyTransactionId: payments.peyTransactionId, appliedCents: payments.appliedCents })
    .from(payments)
    .where(eq(payments.jobId, jobId));
  return { ...job, balanceCents: balanceCents({ totalCents: job.totalCents, payments: recorded }) };
}

function checkChargeable(
  job: NonNullable<Awaited<ReturnType<typeof loadJobForCharge>>>,
  judge: boolean,
  allowlist: readonly string[],
): void {
  if (job.status === "PAID_OFF") throw new ApprovalError("INVALID_INPUT", `El trabajo ${job.id} ya está liquidado.`);
  if (job.status === "CANCELED") throw new ApprovalError("INVALID_INPUT", `El trabajo ${job.id} está cancelado.`);
  if (job.balanceCents <= 0) throw new ApprovalError("INVALID_INPUT", `El trabajo ${job.id} no tiene saldo pendiente.`);
  if (!job.phone10) {
    throw new ApprovalError("INVALID_INPUT", `El cliente del trabajo ${job.id} no tiene teléfono: no se le puede mandar el cobro.`);
  }
  if (judge) {
    if (!allowlist.includes(job.phone10)) {
      throw new ApprovalError("NOT_ALLOWED", "Con el usuario jurado solo se puede cobrar a los teléfonos de prueba autorizados.");
    }
    if (job.balanceCents > JUDGE_MAX_CENTS) {
      throw new ApprovalError("NOT_ALLOWED", `Con el usuario jurado el cobro máximo es ${formatMxn(JUDGE_MAX_CENTS)}.`);
    }
  }
}

export async function proposeChargeBalance(deps: ApprovalsDeps, actor: AppUser, jobId: number): Promise<ApprovalView> {
  if (!Number.isSafeInteger(jobId) || jobId <= 0) throw new ApprovalError("INVALID_INPUT", "El id del trabajo no es válido.");
  const job = await loadJobForCharge(deps.db, jobId);
  if (!job) throw new ApprovalError("NOT_FOUND", `No existe el trabajo ${jobId}.`);
  checkChargeable(job, actor === "judge", deps.judgePhoneAllowlist ?? []);
  return insertProposal(deps, actor, "charge_balance", {
    jobId,
    amountCents: job.balanceCents,
    clientName: job.clientName,
    description: job.description,
    phone: maskPhone(job.phone10)!,
  });
}

// ---------- read ----------

export async function getApproval(deps: ApprovalsDeps, code: string): Promise<ApprovalView | null> {
  if (typeof code !== "string" || code.length === 0 || code.length > 64) return null;
  const [row] = await deps.db.select().from(confirmations).where(eq(confirmations.code, code)).limit(1);
  return row ? toView(row, deps.now?.() ?? new Date()) : null;
}

/** Most recent proposals, for the owner's overview. */
export async function listRecentApprovals(deps: ApprovalsDeps, limit = 10): Promise<ApprovalView[]> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.db.select().from(confirmations).orderBy(desc(confirmations.id)).limit(limit);
  return rows.map((r) => toView(r, now));
}

// ---------- decide ----------

/** The owner may decide anything; the judge only what the judge proposed. */
function assertCanDecide(row: ConfirmationRow, user: AppUser): void {
  if (user === "owner" || row.actor === user) return;
  throw new ApprovalError("NOT_ALLOWED", "Esta propuesta la hizo otro usuario: entra con esa cuenta para decidirla.");
}

function explainUnusable(row: ConfirmationRow, now: Date): never {
  const state = stateOf(row, now);
  if (state === "EXPIRED") throw new ApprovalError("EXPIRED", "La propuesta expiró. Pide al asistente una nueva.");
  throw new ApprovalError(
    "ALREADY_DECIDED",
    state === "APPROVED" ? "Esta propuesta ya se aprobó." : "Esta propuesta ya se rechazó.",
  );
}

async function claim(
  deps: ApprovalsDeps,
  code: string,
  user: AppUser,
  decision: "APPROVED" | "REJECTED",
): Promise<{ row: ConfirmationRow; now: Date }> {
  const now = deps.now?.() ?? new Date();
  const [row] = await deps.db.select().from(confirmations).where(eq(confirmations.code, code)).limit(1);
  if (!row) throw new ApprovalError("NOT_FOUND", "No existe esa propuesta.");
  assertCanDecide(row, user);
  if (stateOf(row, now) !== "PENDING") explainUnusable(row, now);

  if (decision === "APPROVED" && (row.actor === "judge" || user === "judge")) {
    if ((await countJudgeApprovalsToday(deps.db, now)) >= JUDGE_DAILY_APPROVALS) {
      throw new ApprovalError(
        "LIMIT_REACHED",
        `El usuario jurado ya hizo ${JUDGE_DAILY_APPROVALS} aprobaciones hoy, el máximo diario. Intenta mañana.`,
      );
    }
  }

  const [claimed] = await deps.db
    .update(confirmations)
    .set({ usedAt: now, decision, decidedBy: user })
    .where(and(eq(confirmations.id, row.id), isNull(confirmations.usedAt), gt(confirmations.expiresAt, now)))
    .returning();
  if (!claimed) {
    const [fresh] = await deps.db.select().from(confirmations).where(eq(confirmations.id, row.id));
    explainUnusable(fresh, now);
  }
  return { row: claimed, now };
}

export async function rejectApproval(deps: ApprovalsDeps, code: string, user: AppUser): Promise<ApprovalView> {
  try {
    const { row, now } = await claim(deps, code, user, "REJECTED");
    await audit(deps.db, user, `reject_${row.action}`, { code }, "rejected");
    return toView(row, now);
  } catch (err) {
    await audit(deps.db, user, "reject", { code }, `error: ${(err as Error).message}`);
    throw err;
  }
}

/** Spanish message for an execution failure (the person sees it on the page and in the chat). */
function failureMessage(err: unknown): string {
  if (err instanceof JobServiceError) {
    switch (err.code) {
      case "BALANCE_CHANGED":
        return "El saldo cambió desde la propuesta (llegó un pago). No se envió nada: pide una propuesta nueva.";
      case "NO_BALANCE":
        return "El trabajo ya no tiene saldo pendiente. No se envió nada.";
      case "JOB_CLOSED":
        return "El trabajo ya está liquidado o cancelado. No se envió nada.";
      case "NOT_ALLOWED":
        return "El cobro no cumple los límites del usuario jurado. No se envió nada.";
      case "NO_PHONE":
        return "El cliente no tiene teléfono. No se envió nada.";
      case "PUSH_REJECTED":
        return "pey rechazó el cobro, así que no llegó al teléfono. Revisa el número y vuelve a intentarlo.";
      case "PUSH_UNCERTAIN":
        return "No se pudo confirmar si el cobro llegó al teléfono. Para no cobrar dos veces, no se reenviará hasta que expire (1 hora).";
      case "QR_FAILED":
        return "pey no pudo crear el QR. No se creó el trabajo: intenta de nuevo en unos minutos.";
      case "INVALID_INPUT":
        return "Los datos del trabajo no son válidos. No se creó nada.";
      default:
        return "No se pudo completar la acción.";
    }
  }
  return "Algo salió mal al ejecutar la acción. No se reintentará con este código.";
}

export async function approveApproval(deps: ApproveDeps, code: string, user: AppUser): Promise<ApprovalView> {
  let claimed: { row: ConfirmationRow; now: Date };
  try {
    claimed = await claim(deps, code, user, "APPROVED");
  } catch (err) {
    await audit(deps.db, user, "approve", { code }, `error: ${(err as Error).message}`);
    throw err;
  }
  const { row, now } = claimed;
  const judge = row.actor === "judge" || user === "judge";
  const allowlist = deps.judgePhoneAllowlist ?? [];
  const jobDeps: JobServiceDeps = { db: deps.db, pey: deps.pey, actor: user, now: () => now };

  let result: ApprovalResult;
  try {
    if (row.action === "create_job") {
      const p = row.payloadJson as CreateJobPayload;
      // Re-check the limits with the approver's role too (an owner proposal approved by the judge).
      validateCreatePayload(p, judge, allowlist);
      const created = await createJob(jobDeps, {
        clientName: p.clientName,
        phone10: p.phone10,
        description: p.description,
        totalCents: p.totalCents,
        depositCents: p.depositCents,
        dueOn: p.dueOn,
        qrExpirationSeconds: judge ? JUDGE_QR_EXPIRATION_S : 0,
      });
      result = { ok: true, jobId: created.job.id, publicToken: created.job.publicToken, created: created.created };
    } else if (row.action === "charge_balance") {
      const p = row.payloadJson as ChargeBalancePayload;
      const charged = await chargeBalance(jobDeps, p.jobId, {
        expectedCents: p.amountCents,
        ...(judge ? { maxCents: JUDGE_MAX_CENTS, allowedPhones: allowlist } : {}),
      });
      result = {
        ok: true,
        jobId: p.jobId,
        pushChargeId: charged.pushCharge.id,
        amountCents: charged.pushCharge.amountCents,
        phone: charged.phone,
        alreadySent: charged.alreadySent,
      };
    } else {
      result = { ok: false, error: "Acción desconocida." };
    }
  } catch (err) {
    console.error(`approval ${row.action} failed: ${(err as Error).message}`);
    result = { ok: false, error: err instanceof ApprovalError ? err.message : failureMessage(err) };
  }

  const [done] = await deps.db
    .update(confirmations)
    .set({ resultJson: result })
    .where(eq(confirmations.id, row.id))
    .returning();
  await audit(deps.db, user, `approve_${row.action}`, { code, result }, result.ok ? "ok" : `error: ${result.error}`);
  return toView(done, now);
}
