/**
 * The six MCP tools (closed allowlist). None of them writes to the ledger or to pey:
 * crear_trabajo and cobrar_saldo only store a proposal and return the approval link, and the only
 * pey call is cierre_del_dia's read-only GET /transaction/api-key for the reconciliation.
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
import { dailyClose, findJobs, whoOwesMe, type DailyCloseView, type DebtorView, type JobView } from "@/lib/reports";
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
    "Lista los trabajos abiertos con saldo pendiente, ordenados por fecha de entrega: cliente, estado, saldo, días de vencido y último pago. Un trabajo está vencido si su entrega ya pasó, está activo y tiene saldo; uno que aún espera el anticipo no cuenta como vencido. Solo lectura.",
  inputSchema: {},
  outputSchema: {
    total_pendiente: z.string(),
    trabajos_vencidos: z.number(),
    deudores: z.array(
      z.object({
        trabajo_id: z.number(),
        cliente: z.string(),
        descripcion: z.string(),
        estado: z.string(),
        saldo: z.string(),
        saldo_centavos: z.number(),
        vence: z.string().nullable(),
        dias_vencido: z.number(),
        ultimo_pago: z.string().nullable(),
        liga_publica: z.string(),
      }),
    ),
  },
  annotations: readOnly,
  async run(_input, ctx) {
    const debtors = await whoOwesMe(ctx.db, ctx.now());
    return {
      total_pendiente: formatMxn(debtors.reduce((s, d) => s + d.balanceCents, 0)),
      trabajos_vencidos: debtors.filter((d) => d.daysOverdue > 0).length,
      deudores: debtors.map((d) => ({
        trabajo_id: d.jobId,
        cliente: d.clientName,
        descripcion: d.description,
        estado: STATUS_LABELS[d.status] ?? d.status,
        saldo: formatMxn(d.balanceCents),
        saldo_centavos: d.balanceCents,
        vence: d.dueOn ? formatDay(d.dueOn) : null,
        dias_vencido: d.daysOverdue,
        ultimo_pago: d.lastPaymentAt ? formatDateTime(d.lastPaymentAt) : null,
        liga_publica: jobPublicUrl(d.publicToken),
      })),
    };
  },
  formatText: (o) =>
    o.deudores.length === 0
      ? "Nadie te debe: no hay trabajos abiertos con saldo."
      : [
          `Te deben ${o.total_pendiente} en ${o.deudores.length} trabajo(s); ${o.trabajos_vencidos} vencido(s).`,
          ...o.deudores.map(
            (d) =>
              `- ${d.cliente}: ${d.saldo} (trabajo ${d.trabajo_id}, ${d.estado}, ${d.vence ? `entrega ${d.vence}` : "sin fecha de entrega"}${d.dias_vencido > 0 ? `, ${d.dias_vencido} día(s) vencido` : ""}${d.ultimo_pago ? `, último pago ${d.ultimo_pago}` : ", sin pagos"})`,
          ),
        ].join("\n"),
});

// ---------- cierre_del_dia ----------

function reminderMessage(d: DebtorView): string {
  const due = d.dueOn ? (d.daysOverdue > 0 ? `, que vencía el ${formatDay(d.dueOn)}` : `, que vence hoy`) : "";
  return `Hola, ${d.clientName}. Te recuerdo que queda un saldo de ${formatMxn(d.balanceCents)} de «${d.description}»${due}. Puedes pagarlo con CoDi aquí: ${jobPublicUrl(d.publicToken)}. ¡Gracias!`;
}

function reconciliationOutput(r: DailyCloseView["reconciliation"]) {
  if (!r.available) {
    return {
      disponible: false,
      motivo: r.reason,
      coinciden: null,
      faltan_en_vencia: [],
      faltan_en_pey: [],
      montos_distintos: [],
      efectivo_sin_cuadrar: null,
    };
  }
  return {
    disponible: true,
    motivo: null,
    coinciden: r.matchedCount,
    faltan_en_vencia: r.missingLocally.map((t) => ({
      transaccion: t.transactionId,
      monto: formatMxn(t.amountCents),
      fecha: t.paidAt ? formatDateTime(t.paidAt) : null,
    })),
    faltan_en_pey: r.missingInPey.map((p) => ({
      transaccion: p.peyTransactionId ?? "",
      trabajo_id: p.jobId,
      monto: formatMxn(p.amountCents),
      fecha: formatDateTime(p.paidAt),
      estado_en_pey: p.peyStatus === "PENDING" ? "pendiente" : p.peyStatus === null ? "no aparece" : p.peyStatus,
    })),
    montos_distintos: r.amountMismatches.map((p) => ({
      transaccion: p.peyTransactionId ?? "",
      trabajo_id: p.jobId,
      monto_vencia: formatMxn(p.amountCents),
      monto_pey: formatMxn(p.peyAmountCents),
    })),
    efectivo_sin_cuadrar: r.cashCount,
  };
}

const cierreOutput = {
  fecha: z.string(),
  al_momento: z.string(),
  resumen: z.string(),
  cobrado: z.string(),
  pagos_recibidos: z.number(),
  cobrado_por_origen: z.record(z.string(), z.string()),
  excedentes: z.string(),
  excedentes_detalle: z.array(
    z.object({ trabajo_id: z.number(), cliente: z.string(), monto: z.string(), tras_liquidar: z.boolean(), fecha: z.string() }),
  ),
  pagos_sin_trabajo: z.number(),
  pagos_sin_trabajo_monto: z.string(),
  pagos_sin_trabajo_detalle: z.array(z.object({ transaccion: z.string().nullable(), monto: z.string(), fecha: z.string() })),
  avisos_de_pey_con_error: z.array(z.object({ webhook_id: z.string(), tipo: z.string().nullable(), detalle: z.string(), recibido: z.string() })),
  pendiente_total: z.string(),
  trabajos_con_saldo: z.number(),
  trabajos_vencidos: z.number(),
  vencidos: z.array(z.object({ trabajo_id: z.number(), cliente: z.string(), saldo: z.string(), dias_vencido: z.number() })),
  cuadre_pey: z.object({
    disponible: z.boolean(),
    motivo: z.string().nullable(),
    coinciden: z.number().nullable(),
    faltan_en_vencia: z.array(z.object({ transaccion: z.string(), monto: z.string(), fecha: z.string().nullable() })),
    faltan_en_pey: z.array(
      z.object({ transaccion: z.string(), trabajo_id: z.number().nullable(), monto: z.string(), fecha: z.string(), estado_en_pey: z.string() }),
    ),
    montos_distintos: z.array(
      z.object({ transaccion: z.string(), trabajo_id: z.number().nullable(), monto_vencia: z.string(), monto_pey: z.string() }),
    ),
    efectivo_sin_cuadrar: z.number().nullable(),
  }),
  recordatorios_propuestos: z.array(z.object({ trabajo_id: z.number(), cliente: z.string(), mensaje: z.string() })),
};

function closeSummary(c: DailyCloseView): string {
  const r = c.reconciliation;
  const diffs = r.available ? r.missingLocally.length + r.missingInPey.length + r.amountMismatches.length : 0;
  const cuadre = !r.available
    ? "cuadre con pey no disponible"
    : diffs === 0
      ? "cuadra con pey"
      : `${diffs} diferencia(s) con pey`;
  return [
    `Cierre del ${formatDay(c.day)}: cobrado ${formatMxn(c.collectedCents)} en ${c.paymentCount} pago(s)`,
    `te deben ${formatMxn(c.pendingCents)} (${c.overdue.length} vencido(s))`,
    `excedentes ${formatMxn(c.overpaymentCents)}`,
    `${c.orphanCount} pago(s) sin trabajo`,
    `${cuadre}.`,
  ].join("; ");
}

const cierreDelDia = defineTool({
  name: "cierre_del_dia",
  title: "Cierre del día",
  description: [
    "Cierre de un día (hora de la Ciudad de México): cobrado por origen, excedentes (incluye pagos tras liquidar), pagos sin trabajo,",
    "lo que te deben y los trabajos vencidos (al momento de la consulta), y el cuadre contra las transacciones de pey:",
    "pagos que pey tiene y VencIA no, pagos que VencIA tiene y pey no, y montos distintos.",
    "Incluye recordatorios PROPUESTOS para los clientes con saldo vencido o que vence hoy: VencIA no los envía; la persona decide si los manda.",
    "Solo lectura: consulta pey sin cambiar nada.",
  ].join(" "),
  inputSchema: {
    fecha: isoDay.optional().describe("Día a cerrar, AAAA-MM-DD. Por defecto, hoy."),
  },
  outputSchema: cierreOutput,
  annotations: { ...readOnly, openWorldHint: true },
  async run(input, ctx) {
    const now = ctx.now();
    const day = input.fecha ?? businessDay(now);
    const c = await dailyClose(ctx.db, day, { now, pey: ctx.pey ?? null });
    return {
      fecha: formatDay(c.day),
      al_momento: formatDateTime(now),
      resumen: closeSummary(c),
      cobrado: formatMxn(c.collectedCents),
      pagos_recibidos: c.paymentCount,
      cobrado_por_origen: Object.fromEntries(
        Object.entries(c.collectedBySource).map(([k, v]) => [SOURCE_LABELS[k] ?? k, formatMxn(v ?? 0)]),
      ),
      excedentes: formatMxn(c.overpaymentCents),
      excedentes_detalle: c.overpayments.map((o) => ({
        trabajo_id: o.jobId,
        cliente: o.clientName,
        monto: formatMxn(o.overpaymentCents),
        tras_liquidar: o.afterPaidOff,
        fecha: formatDateTime(o.paidAt),
      })),
      pagos_sin_trabajo: c.orphanCount,
      pagos_sin_trabajo_monto: formatMxn(c.orphanCents),
      pagos_sin_trabajo_detalle: c.orphans.map((o) => ({
        transaccion: o.peyTransactionId,
        monto: formatMxn(o.amountCents),
        fecha: formatDateTime(o.paidAt),
      })),
      avisos_de_pey_con_error: c.webhookErrors.map((e) => ({
        webhook_id: e.webhookId,
        tipo: e.type,
        detalle:
          e.reason === "INVALID_PAYLOAD"
            ? "llegó con un formato inesperado; búscalo en los registros de webhooks de pey"
            : "falló al registrarse; pey lo reintenta",
        recibido: formatDateTime(e.receivedAt),
      })),
      pendiente_total: formatMxn(c.pendingCents),
      trabajos_con_saldo: c.debtorCount,
      trabajos_vencidos: c.overdue.length,
      vencidos: c.overdue.map((d) => ({
        trabajo_id: d.jobId,
        cliente: d.clientName,
        saldo: formatMxn(d.balanceCents),
        dias_vencido: d.daysOverdue,
      })),
      cuadre_pey: reconciliationOutput(c.reconciliation),
      recordatorios_propuestos: c.reminders.map((d) => ({ trabajo_id: d.jobId, cliente: d.clientName, mensaje: reminderMessage(d) })),
    };
  },
  formatText: (o) => {
    const lines = [o.resumen, ""];
    const sources = Object.entries(o.cobrado_por_origen);
    if (sources.length > 0) lines.push("Cobrado por origen:", ...sources.map(([k, v]) => `- ${k}: ${v}`));
    if (o.excedentes_detalle.length > 0) {
      lines.push(
        "Excedentes (saldo a favor del cliente):",
        ...o.excedentes_detalle.map(
          (e) => `- ${e.cliente}, trabajo ${e.trabajo_id}: ${e.monto}${e.tras_liquidar ? " (pago tras liquidar)" : ""} · ${e.fecha}`,
        ),
      );
    }
    if (o.pagos_sin_trabajo_detalle.length > 0) {
      lines.push(
        "Pagos sin trabajo:",
        ...o.pagos_sin_trabajo_detalle.map((p) => `- ${p.monto} · ${p.fecha}${p.transaccion ? ` · transacción ${p.transaccion}` : ""}`),
      );
    }
    if (o.avisos_de_pey_con_error.length > 0) {
      lines.push(
        "Avisos de pago de pey que no se pudieron registrar:",
        ...o.avisos_de_pey_con_error.map((e) => `- ${e.recibido} · ${e.tipo ?? "sin tipo"} · ${e.detalle}`),
      );
    }
    const c = o.cuadre_pey;
    if (!c.disponible) {
      lines.push(`Cuadre con pey: no disponible. ${c.motivo ?? ""}`.trim());
    } else {
      lines.push(
        `Cuadre con pey: ${c.coinciden} pago(s) coinciden${c.efectivo_sin_cuadrar ? `; ${c.efectivo_sin_cuadrar} en efectivo no pasan por pey` : ""}.`,
      );
      for (const t of c.faltan_en_vencia) lines.push(`- Falta en VencIA: ${t.monto}${t.fecha ? ` · ${t.fecha}` : ""} · transacción ${t.transaccion}`);
      for (const p of c.faltan_en_pey) {
        lines.push(`- Falta en pey (${p.estado_en_pey}): ${p.monto} · ${p.fecha}${p.trabajo_id ? ` · trabajo ${p.trabajo_id}` : ""} · transacción ${p.transaccion}`);
      }
      for (const m of c.montos_distintos) {
        lines.push(`- Monto distinto: VencIA ${m.monto_vencia}, pey ${m.monto_pey}${m.trabajo_id ? ` · trabajo ${m.trabajo_id}` : ""} · transacción ${m.transaccion}`);
      }
    }
    lines.push(`Te deben ${o.pendiente_total} en ${o.trabajos_con_saldo} trabajo(s) (al ${o.al_momento}).`);
    for (const v of o.vencidos) lines.push(`- Vencido: ${v.cliente}, trabajo ${v.trabajo_id}: ${v.saldo}, ${v.dias_vencido} día(s)`);
    if (o.recordatorios_propuestos.length > 0) {
      lines.push(
        "Recordatorios propuestos (VencIA no los envía; mándalos tú si quieres):",
        ...o.recordatorios_propuestos.map((r) => `- Trabajo ${r.trabajo_id}: ${r.mensaje}`),
      );
    }
    return lines.join("\n");
  },
});

export const MCP_TOOLS: readonly AnyMcpTool[] = [
  crearTrabajo,
  cobrarSaldo,
  estadoAprobacion,
  verTrabajo,
  quienMeDebe,
  cierreDelDia,
];
