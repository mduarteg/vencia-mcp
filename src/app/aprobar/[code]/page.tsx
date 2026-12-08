import type { Metadata } from "next";
import { Suspense } from "react";
import { buttonPrimary, buttonSecondary, Notice, Shell } from "@/components/shell";
import {
  getApproval,
  JUDGE_DAILY_APPROVALS,
  JUDGE_MAX_CENTS,
  type ApprovalView,
  type ChargeBalancePayload,
  type CreateJobPayload,
} from "@/lib/approvals/service";
import { USER_LABELS, type AppUser } from "@/lib/auth/users";
import { requireUser } from "@/lib/auth/web";
import { jobPublicUrl } from "@/lib/config";
import { getDb } from "@/lib/db";
import { formatDateTime, formatDay, formatMxn } from "@/lib/format";
import { maskPhone } from "@/lib/jobs/service";
import { decide } from "./actions";

export const metadata: Metadata = { title: "Aprobar · VencIA", robots: { index: false } };

const NOTICES: Record<string, string> = {
  NOT_FOUND: "No existe esa propuesta.",
  NOT_ALLOWED: "Tu usuario no puede decidir esta propuesta o no cumple los límites del usuario jurado.",
  LIMIT_REACHED: `El usuario jurado llegó al máximo de ${JUDGE_DAILY_APPROVALS} aprobaciones de hoy.`,
  EXPIRED: "La propuesta expiró. Pide al asistente una nueva.",
  ALREADY_DECIDED: "Esta propuesta ya se decidió; un código sirve una sola vez.",
};

export default function ApprovePage({ params, searchParams }: PageProps<"/aprobar/[code]">) {
  return (
    <Shell title="Aprobar">
      <Suspense fallback={<p className="text-sm opacity-60">Cargando…</p>}>
        <Approval params={params} searchParams={searchParams} />
      </Suspense>
    </Shell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-neutral-200 py-2 text-sm last:border-0 dark:border-neutral-800">
      <dt className="opacity-70">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function Details({ view }: { view: ApprovalView }) {
  if (view.action === "create_job") {
    const p = view.payload as CreateJobPayload;
    return (
      <>
        <p className="text-lg">
          Crear un trabajo con su <strong>QR CoDi</strong> de monto libre.
        </p>
        <dl className="rounded-lg border border-neutral-200 px-4 dark:border-neutral-800">
          <Row label="Cliente" value={p.clientName} />
          <Row label="Teléfono" value={maskPhone(p.phone10) ?? "sin teléfono"} />
          <Row label="Descripción" value={p.description} />
          <Row label="Total" value={formatMxn(p.totalCents)} />
          <Row label="Anticipo" value={formatMxn(p.depositCents)} />
          <Row label="Entrega" value={p.dueOn ? formatDay(p.dueOn) : "sin fecha"} />
        </dl>
      </>
    );
  }
  const p = view.payload as ChargeBalancePayload;
  return (
    <>
      <p className="text-lg">
        Mandar un <strong>cobro CoDi de {formatMxn(p.amountCents)}</strong> al celular {p.phone}.
      </p>
      <dl className="rounded-lg border border-neutral-200 px-4 dark:border-neutral-800">
        <Row label="Cliente" value={p.clientName} />
        <Row label="Trabajo" value={`${p.jobId} · ${p.description}`} />
        <Row label="Monto" value={formatMxn(p.amountCents)} />
        <Row label="Vigencia del cobro" value="1 hora" />
      </dl>
    </>
  );
}

function Outcome({ view }: { view: ApprovalView }) {
  if (view.state === "PENDING") return null;
  if (view.state === "EXPIRED") return <Notice tone="error">La propuesta expiró sin decisión. No se hizo nada.</Notice>;
  if (view.state === "REJECTED") {
    return <Notice>Rechazada{view.decidedAt ? ` el ${formatDateTime(view.decidedAt)}` : ""}. No se hizo nada.</Notice>;
  }
  const r = view.result;
  if (!r) return <Notice>Aprobada; se está ejecutando. Recarga en unos segundos.</Notice>;
  if (!r.ok) return <Notice tone="error">Aprobada, pero no se pudo completar: {r.error}</Notice>;
  if ("publicToken" in r) {
    return (
      <Notice tone="ok">
        {r.created ? `Trabajo ${r.jobId} creado con su QR.` : `Ya existía este trabajo (trabajo ${r.jobId}); no se duplicó.`}{" "}
        <a className="underline" href={jobPublicUrl(r.publicToken)}>
          Ver página del trabajo
        </a>
      </Notice>
    );
  }
  return (
    <Notice tone="ok">
      {r.alreadySent
        ? `Ya había un cobro vigente al ${r.phone}; no se mandó otro.`
        : `Cobro de ${formatMxn(r.amountCents)} enviado al ${r.phone}. El cliente lo acepta en la app de su banco.`}
    </Notice>
  );
}

async function Approval({
  params,
  searchParams,
}: {
  params: PageProps<"/aprobar/[code]">["params"];
  searchParams: PageProps<"/aprobar/[code]">["searchParams"];
}) {
  const { code } = await params;
  const user: AppUser = await requireUser(`/aprobar/${encodeURIComponent(code)}`);
  const sp = await searchParams;
  const notice = typeof sp.aviso === "string" ? NOTICES[sp.aviso] : undefined;
  const view = await getApproval({ db: getDb() }, code);
  if (!view || (user === "judge" && view.proposedBy !== "judge")) {
    return <Notice tone="error">No existe esa propuesta.</Notice>;
  }
  const judgeInvolved = view.proposedBy === "judge" || user === "judge";

  return (
    <div className="flex flex-col gap-4">
      {notice ? <Notice tone="error">{notice}</Notice> : null}
      <Details view={view} />
      <p className="text-xs opacity-60">
        Propuesta por el asistente ({USER_LABELS[view.proposedBy as AppUser] ?? view.proposedBy}) · vence{" "}
        {formatDateTime(view.expiresAt)} · un solo uso
      </p>
      {judgeInvolved ? (
        <p className="text-xs opacity-60">
          Usuario jurado: máximo {formatMxn(JUDGE_MAX_CENTS)} por trabajo o cobro, QR válido 24 horas y {JUDGE_DAILY_APPROVALS}{" "}
          aprobaciones al día.
        </p>
      ) : null}
      <Outcome view={view} />
      {view.state === "PENDING" ? (
        <form action={decide} className="flex flex-col gap-3">
          <input type="hidden" name="code" value={view.code} />
          <button type="submit" name="decision" value="approve" className={buttonPrimary}>
            Aprobar
          </button>
          <button type="submit" name="decision" value="reject" className={buttonSecondary}>
            Rechazar
          </button>
        </form>
      ) : null}
      <p className="text-xs opacity-60">Sesión: {USER_LABELS[user]}</p>
    </div>
  );
}
