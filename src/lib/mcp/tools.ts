/**
 * The six MCP tools (closed allowlist). None of them writes to the ledger or calls pey:
 * crear_trabajo and cobrar_saldo only store a proposal and return the approval link.
 * Names, descriptions and output keys are Spanish: the model reads them and shows them in the chat.
 */
import { z } from "zod";
import {
  getApproval,
  proposeChargeBalance,
  proposeCreateJob,
  type ApprovalView,
  type ChargeBalancePayload,
  type CreateJobPayload,
} from "@/lib/approvals/service";
import { approvalUrl, jobPublicUrl } from "@/lib/config";
import { businessDay, isIsoDate } from "@/lib/dates";
import { formatDateTime, formatDay, formatMxn } from "@/lib/format";
import { maskPhone } from "@/lib/jobs/service";
import { dailyClose, findJobs, whoOwesMe, type JobView } from "@/lib/reports";
import { ToolError } from "./errors";
import { defineTool, type AnyMcpTool } from "./types";

const STATUS_LABELS: Record<string, string> = {
  AWAITING_DEPOSIT: "esperando anticipo",
  ACTIVE: "activo",
  PAID_OFF: "liquidado",
  CANCELED: "cancelado",
};
const KIND_LABELS: Record<string, string> = {
  DEPOSIT: "anticipo",
  INSTALLMENT: "abono",
  BALANCE: "saldo",
  OVERPAYMENT: "excedente",
  ORPHAN: "sin trabajo",
};
const SOURCE_LABELS: Record<string, string> = { CODI_QR: "QR CoDi", CODI_PUSH: "cobro CoDi al celular", CASH: "efectivo" };
const STATE_LABELS: Record<string, string> = {
  PENDING: "PENDIENTE",
  APPROVED: "APROBADA",
  REJECTED: "RECHAZADA",
  EXPIRED: "EXPIRADA",
};

const isoDay = z
  .string()
  .refine(isIsoDate, { message: "Usa el formato AAAA-MM-DD." })
  .describe("Fecha en formato AAAA-MM-DD (hora de la Ciudad de México).");

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const proposes = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

// ---------- shared output pieces ----------

const proposalOutput = {
  codigo: z.string(),
  liga_aprobacion: z.string(),
  expira: z.string(),
  resumen: z.string(),
};

function proposalResult(view: ApprovalView, resumen: string) {
  return {
    codigo: view.code,
    liga_aprobacion: approvalUrl(view.code),
    expira: formatDateTime(view.expiresAt),
    resumen,
  };
}

function proposalText(o: { liga_aprobacion: string; expira: string; resumen: string; codigo: string }) {
  return [
    o.resumen,
    "",
    `Todavía no se hizo nada. Para confirmarlo, el dueño abre esta liga y toca «Aprobar»: ${o.liga_aprobacion}`,
    `La liga vence ${o.expira} y sirve una sola vez (código ${o.codigo}).`,
  ].join("\n");
}

// ---------- crear_trabajo ----------

const crearTrabajo = defineTool({
  name: "crear_trabajo",
  title: "Proponer un trabajo nuevo",
  description: [
    "Propone dar de alta un trabajo (pedido, apartado o servicio) con total, anticipo y fecha de entrega.",
    "NO crea nada: devuelve un resumen y una liga de aprobación que vence en 10 minutos.",
    "Al aprobarla, VencIA crea el trabajo con su QR CoDi de monto libre (para el anticipo y los abonos) y su página pública.",
    "Comparte la liga tal cual con la persona y no digas que el trabajo ya existe hasta que estado_aprobacion responda APROBADA.",
    "Montos en pesos mexicanos (por ejemplo 1200 o 1200.50).",
  ].join(" "),
  inputSchema: {
    cliente: z.string().min(1).max(120).describe("Nombre del cliente."),
    telefono: z
      .string()
      .max(20)
      .optional()
      .describe("Celular del cliente a 10 dígitos. Opcional, pero sin él no se le puede cobrar el saldo al celular."),
    descripcion: z.string().min(1).max(500).describe("Qué se va a entregar, por ejemplo «Apartado de evento: 200 paletas»."),
    total_mxn: z.number().positive().describe("Total del trabajo en pesos."),
    anticipo_mxn: z.number().min(0).default(0).describe("Anticipo que se pide en pesos (0 si no hay)."),
    vence: isoDay.optional().describe("Fecha de entrega o vencimiento del saldo, AAAA-MM-DD."),
  },
  outputSchema: proposalOutput,
  annotations: proposes,
  async run(input, ctx) {
    const view = await proposeCreateJob(
      { db: ctx.db, now: ctx.now, judgePhoneAllowlist: ctx.judgePhoneAllowlist },
      ctx.user,
      {
        clientName: input.cliente,
        phone: input.telefono ?? null,
        description: input.descripcion,
        totalPesos: input.total_mxn,
        depositPesos: input.anticipo_mxn ?? 0,
        dueOn: input.vence ?? null,
      },
    );
    const p = view.payload as CreateJobPayload;
    const resumen = [
      `Propuesta: trabajo para ${p.clientName}${p.phone10 ? ` (${maskPhone(p.phone10)})` : ""}.`,
      `«${p.description}» · total ${formatMxn(p.totalCents)} · anticipo ${formatMxn(p.depositCents)}`,
      p.dueOn ? `· entrega ${formatDay(p.dueOn)}` : "· sin fecha de entrega",
    ].join(" ");
    return proposalResult(view, resumen);
  },
  formatText: proposalText,
});

// ---------- cobrar_saldo ----------

const cobrarSaldo = defineTool({
  name: "cobrar_saldo",
  title: "Proponer el cobro del saldo",
  description: [
    "Propone cobrar el saldo pendiente de un trabajo con una solicitud de pago CoDi al celular del cliente (vence en 1 hora).",
    "NO envía nada: devuelve un resumen y una liga de aprobación que vence en 10 minutos.",
    "El cobro sale solo cuando el dueño lo aprueba en esa liga. Si llega un pago antes de aprobar, el saldo cambia y hay que proponerlo de nuevo.",
    "Usa ver_trabajo para obtener el trabajo_id.",
  ].join(" "),
  inputSchema: {
    trabajo_id: z.number().int().positive().describe("Id del trabajo (lo da ver_trabajo o quien_me_debe)."),
  },
  outputSchema: proposalOutput,
  annotations: proposes,
  async run(input, ctx) {
    const view = await proposeChargeBalance(
      { db: ctx.db, now: ctx.now, judgePhoneAllowlist: ctx.judgePhoneAllowlist },
      ctx.user,
      input.trabajo_id,
    );
    const p = view.payload as ChargeBalancePayload;
    const resumen = `Propuesta: cobrar ${formatMxn(p.amountCents)} de saldo a ${p.clientName} (${p.phone}) por «${p.description}», trabajo ${p.jobId}.`;
    return proposalResult(view, resumen);
  },
  formatText: proposalText,
});

// ---------- estado_aprobacion ----------

const estadoAprobacion = defineTool({
  name: "estado_aprobacion",
  title: "Estado de una aprobación",
  description:
    "Consulta si una propuesta (de crear_trabajo o cobrar_saldo) está PENDIENTE, APROBADA (con su resultado), RECHAZADA o EXPIRADA. Úsala después de que la persona diga que ya aprobó.",
  inputSchema: {
    codigo: z.string().min(1).max(64).describe("Código de la propuesta (viene al final de la liga de aprobación)."),
  },
  outputSchema: {
    codigo: z.string(),
    estado: z.enum(["PENDIENTE", "APROBADA", "RECHAZADA", "EXPIRADA"]),
    accion: z.string(),
    resultado: z.string().nullable(),
    trabajo_id: z.number().nullable(),
    liga_publica: z.string().nullable(),
  },
  annotations: readOnly,
  async run(input, ctx) {
    const view = await getApproval({ db: ctx.db, now: ctx.now }, input.codigo.trim());
    if (!view) throw new ToolError("NOT_FOUND", "No existe una propuesta con ese código.");
    if (ctx.user === "judge" && view.proposedBy !== "judge") {
      throw new ToolError("NOT_FOUND", "No existe una propuesta con ese código.");
    }
    let resultado: string | null = null;
    let trabajoId: number | null = null;
    let ligaPublica: string | null = null;
    const r = view.result;
    if (view.state === "APPROVED") {
      if (!r) resultado = "Aprobada; se está ejecutando. Vuelve a consultar en unos segundos.";
      else if (!r.ok) resultado = `Aprobada, pero no se pudo completar: ${r.error}`;
      else if ("publicToken" in r) {
        trabajoId = r.jobId;
        ligaPublica = jobPublicUrl(r.publicToken);
        resultado = r.created
          ? `Trabajo ${r.jobId} creado con su QR CoDi. El cliente puede pagar el anticipo y abonar en la página pública.`
          : `Ya existía un trabajo idéntico de hoy (trabajo ${r.jobId}); no se duplicó.`;
      } else {
        trabajoId = r.jobId;
        resultado = r.alreadySent
          ? `Ya había un cobro vigente al ${r.phone}; no se mandó otro.`
          : `Se mandó el cobro de ${formatMxn(r.amountCents)} al ${r.phone}. El cliente lo acepta en la app de su banco.`;
      }
    } else if (view.state === "REJECTED") {
      resultado = "La persona rechazó la propuesta. No se hizo nada.";
    } else if (view.state === "EXPIRED") {
      resultado = "La liga expiró sin decisión. No se hizo nada; si aún se quiere, propón de nuevo.";
    }
    return {
      codigo: view.code,
      estado: STATE_LABELS[view.state] as "PENDIENTE" | "APROBADA" | "RECHAZADA" | "EXPIRADA",
      accion: view.action === "create_job" ? "crear_trabajo" : "cobrar_saldo",
      resultado,
      trabajo_id: trabajoId,
      liga_publica: ligaPublica,
    };
  },
  formatText: (o) =>
    [`Propuesta ${o.codigo} (${o.accion}): ${o.estado}.`, o.resultado, o.liga_publica ? `Página del trabajo: ${o.liga_publica}` : null]
      .filter(Boolean)
      .join("\n"),
});

// ---------- ver_trabajo ----------

const jobOutput = z.object({
  trabajo_id: z.number(),
  cliente: z.string(),
  descripcion: z.string(),
  estado: z.string(),
  total: z.string(),
  anticipo: z.string(),
  pagado: z.string(),
  saldo: z.string(),
  saldo_centavos: z.number(),
  vence: z.string().nullable(),
  vencido: z.boolean(),
  liga_publica: z.string(),
  pagos: z.array(z.object({ fecha: z.string(), monto: z.string(), tipo: z.string(), origen: z.string() })),
  cobro_pendiente: z.string().nullable(),
});

function jobToOutput(j: JobView): z.infer<typeof jobOutput> {
  return {
    trabajo_id: j.id,
    cliente: j.clientName,
    descripcion: j.description,
    estado: STATUS_LABELS[j.status] ?? j.status,
    total: formatMxn(j.totalCents),
    anticipo: formatMxn(j.depositCents),
    pagado: formatMxn(j.paidCents),
    saldo: formatMxn(j.balanceCents),
    saldo_centavos: j.balanceCents,
    vence: j.dueOn ? formatDay(j.dueOn) : null,
    vencido: j.overdue,
    liga_publica: jobPublicUrl(j.publicToken),
    pagos: j.payments.map((p) => ({
      fecha: formatDateTime(p.paidAt),
      monto: formatMxn(p.amountCents),
      tipo: KIND_LABELS[p.kind] ?? p.kind,
      origen: SOURCE_LABELS[p.source] ?? p.source,
    })),
    cobro_pendiente: j.pendingPush
      ? `Cobro de ${formatMxn(j.pendingPush.amountCents)} enviado al celular${j.pendingPush.expiresAt ? `, vence ${formatDateTime(j.pendingPush.expiresAt)}` : ""}.`
      : null,
  };
}

const verTrabajo = defineTool({
  name: "ver_trabajo",
  title: "Ver un trabajo",
  description:
    "Muestra un trabajo con total, anticipo, pagos recibidos, saldo, estado y la liga de su página pública. Busca por trabajo_id o por nombre del cliente (coincidencia parcial; hasta 5, el más reciente primero). Sin parámetros, muestra los 5 más recientes.",
  inputSchema: {
    trabajo_id: z.number().int().positive().optional().describe("Id del trabajo."),
    cliente: z.string().min(1).max(120).optional().describe("Nombre (o parte del nombre) del cliente."),
  },
  outputSchema: { trabajos: z.array(jobOutput) },
  annotations: readOnly,
  async run(input, ctx) {
    const found = await findJobs(ctx.db, { jobId: input.trabajo_id, clientName: input.cliente }, ctx.now());
    if (found.length === 0) {
      throw new ToolError("NOT_FOUND", input.trabajo_id ? `No existe el trabajo ${input.trabajo_id}.` : "No encontré trabajos con ese cliente.");
    }
    return { trabajos: found.map(jobToOutput) };
  },
  formatText: (o) =>
    o.trabajos
      .map((t) =>
        [
          `Trabajo ${t.trabajo_id} · ${t.cliente} · «${t.descripcion}» · ${t.estado}${t.vencido ? " (VENCIDO)" : ""}`,
          `Total ${t.total} · anticipo ${t.anticipo} · pagado ${t.pagado} · saldo ${t.saldo}${t.vence ? ` · entrega ${t.vence}` : ""}`,
          ...t.pagos.map((p) => `  - ${p.fecha}: ${p.monto} (${p.tipo}, ${p.origen})`),
          t.cobro_pendiente,
          `Página pública: ${t.liga_publica}`,
        ]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n\n"),
});

// ---------- quien_me_debe ----------

const quienMeDebe = defineTool({
  name: "quien_me_debe",
  title: "¿Quién me debe?",
  description:
    "Lista los trabajos abiertos con saldo pendiente, ordenados por fecha de entrega: cliente, saldo, días de vencido y último pago. Solo lectura.",
  inputSchema: {},
  outputSchema: {
    total_pendiente: z.string(),
    deudores: z.array(
      z.object({
        trabajo_id: z.number(),
        cliente: z.string(),
        descripcion: z.string(),
        saldo: z.string(),
        vence: z.string().nullable(),
        dias_vencido: z.number(),
        ultimo_pago: z.string().nullable(),
      }),
    ),
  },
  annotations: readOnly,
  async run(_input, ctx) {
    const debtors = await whoOwesMe(ctx.db, ctx.now());
    return {
      total_pendiente: formatMxn(debtors.reduce((s, d) => s + d.balanceCents, 0)),
      deudores: debtors.map((d) => ({
        trabajo_id: d.jobId,
        cliente: d.clientName,
        descripcion: d.description,
        saldo: formatMxn(d.balanceCents),
        vence: d.dueOn ? formatDay(d.dueOn) : null,
        dias_vencido: d.daysOverdue,
        ultimo_pago: d.lastPaymentAt ? formatDateTime(d.lastPaymentAt) : null,
      })),
    };
  },
  formatText: (o) =>
    o.deudores.length === 0
      ? "Nadie te debe: no hay trabajos abiertos con saldo."
      : [
          `Te deben ${o.total_pendiente} en ${o.deudores.length} trabajo(s):`,
          ...o.deudores.map(
            (d) =>
              `- ${d.cliente}: ${d.saldo} (trabajo ${d.trabajo_id}${d.vence ? `, entrega ${d.vence}` : ""}${d.dias_vencido > 0 ? `, ${d.dias_vencido} día(s) vencido` : ""}${d.ultimo_pago ? `, último pago ${d.ultimo_pago}` : ", sin pagos"})`,
          ),
        ].join("\n"),
});

// ---------- cierre_del_dia ----------

const cierreDelDia = defineTool({
  name: "cierre_del_dia",
  title: "Cierre del día",
  description:
    "Resumen de un día (hora de la Ciudad de México): cobrado por origen, excedentes, pagos sin trabajo, pendiente total y trabajos vencidos. Solo lectura; no envía recordatorios.",
  inputSchema: {
    fecha: isoDay.optional().describe("Día a cerrar, AAAA-MM-DD. Por defecto, hoy."),
  },
  outputSchema: {
    fecha: z.string(),
    cobrado: z.string(),
    cobrado_por_origen: z.record(z.string(), z.string()),
    excedentes: z.string(),
    pagos_sin_trabajo: z.number(),
    pendiente_total: z.string(),
    trabajos_vencidos: z.number(),
  },
  annotations: readOnly,
  async run(input, ctx) {
    const day = input.fecha ?? businessDay(ctx.now());
    const c = await dailyClose(ctx.db, day, ctx.now());
    return {
      fecha: formatDay(c.day),
      cobrado: formatMxn(c.collectedCents),
      cobrado_por_origen: Object.fromEntries(
        Object.entries(c.collectedBySource).map(([k, v]) => [SOURCE_LABELS[k] ?? k, formatMxn(v)]),
      ),
      excedentes: formatMxn(c.overpaymentCents),
      pagos_sin_trabajo: c.orphanCount,
      pendiente_total: formatMxn(c.pendingCents),
      trabajos_vencidos: c.overdueCount,
    };
  },
  formatText: (o) =>
    [
      `Cierre del ${o.fecha}: cobrado ${o.cobrado}; pendiente ${o.pendiente_total}; ${o.trabajos_vencidos} trabajo(s) vencido(s).`,
      ...Object.entries(o.cobrado_por_origen).map(([k, v]) => `- ${k}: ${v}`),
      `Excedentes: ${o.excedentes}. Pagos sin trabajo: ${o.pagos_sin_trabajo}.`,
    ].join("\n"),
});

export const MCP_TOOLS: readonly AnyMcpTool[] = [
  crearTrabajo,
  cobrarSaldo,
  estadoAprobacion,
  verTrabajo,
  quienMeDebe,
  cierreDelDia,
];
