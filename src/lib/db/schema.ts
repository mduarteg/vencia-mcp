// VencIA schema. Money is always stored as integer cents.
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const id = () => integer("id").primaryKey().generatedAlwaysAsIdentity();

export const jobStatus = pgEnum("job_status", [
  "AWAITING_DEPOSIT",
  "ACTIVE",
  "PAID_OFF",
  "CANCELED",
]);
export const paymentSource = pgEnum("payment_source", ["CODI_QR", "CODI_PUSH", "CASH"]);
export const paymentKind = pgEnum("payment_kind", [
  "DEPOSIT",
  "INSTALLMENT",
  "BALANCE",
  "OVERPAYMENT",
  "ORPHAN",
]);
export const pushChargeStatus = pgEnum("push_charge_status", ["SENT", "PAID", "EXPIRED"]);

export const clients = pgTable("clients", {
  id: id(),
  name: text("name").notNull(),
  phone10: text("phone_10"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    clientId: integer("client_id")
      .notNull()
      .references(() => clients.id),
    description: text("description").notNull(),
    totalCents: integer("total_cents").notNull(),
    depositCents: integer("deposit_cents").notNull().default(0),
    dueOn: date("due_on", { mode: "string" }),
    status: jobStatus("status").notNull().default("AWAITING_DEPOSIT"),
    peyQrId: text("pey_qr_id").unique(),
    qrString: text("qr_string"),
    qrPngB64: text("qr_png_b64"),
    numRef: text("num_ref"),
    publicToken: text("public_token").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    paidOffAt: ts("paid_off_at"),
  },
  (t) => [
    check("jobs_total_positive", sql`${t.totalCents} > 0`),
    check(
      "jobs_deposit_range",
      sql`${t.depositCents} >= 0 AND ${t.depositCents} <= ${t.totalCents}`,
    ),
    index("jobs_client_idx").on(t.clientId),
  ],
);

// One row per pey transaction. When a payment exceeds the balance, the row keeps
// the full amount pey reports and splits it into the applied part and the
// overpayment: amount_cents = applied_cents + overpayment_cents.
export const payments = pgTable(
  "payments",
  {
    id: id(),
    jobId: integer("job_id").references(() => jobs.id),
    peyTransactionId: text("pey_transaction_id").unique(),
    source: paymentSource("source").notNull(),
    kind: paymentKind("kind").notNull(),
    amountCents: integer("amount_cents").notNull(),
    appliedCents: integer("applied_cents").notNull(),
    overpaymentCents: integer("overpayment_cents").notNull().default(0),
    paidAt: ts("paid_at").notNull(),
    rawJson: jsonb("raw_json"),
  },
  (t) => [
    check("payments_amount_positive", sql`${t.amountCents} > 0`),
    check(
      "payments_split",
      sql`${t.appliedCents} >= 0 AND ${t.overpaymentCents} >= 0 AND ${t.appliedCents} + ${t.overpaymentCents} = ${t.amountCents}`,
    ),
    check("payments_orphan_without_job", sql`(${t.kind} = 'ORPHAN') = (${t.jobId} IS NULL)`),
    index("payments_job_idx").on(t.jobId),
  ],
);

export const pushCharges = pgTable(
  "push_charges",
  {
    id: id(),
    jobId: integer("job_id")
      .notNull()
      .references(() => jobs.id),
    amountCents: integer("amount_cents").notNull(),
    peyTransactionId: text("pey_transaction_id").unique(),
    codiId: text("codi_id"),
    expiresAt: ts("expires_at"),
    status: pushChargeStatus("status").notNull().default("SENT"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [check("push_charges_amount_positive", sql`${t.amountCents} > 0`)],
);

export const webhookEvents = pgTable("webhook_events", {
  id: id(),
  webhookId: text("webhook_id").notNull().unique(),
  type: text("type"),
  receivedAt: ts("received_at").notNull().defaultNow(),
  processedAt: ts("processed_at"),
  error: text("error"),
  rawJson: jsonb("raw_json"),
});

export const confirmations = pgTable("confirmations", {
  id: id(),
  code: text("code").notNull().unique(),
  action: text("action").notNull(),
  payloadJson: jsonb("payload_json").notNull(),
  actor: text("actor").notNull(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  payloadJson: jsonb("payload_json"),
  result: text("result"),
  createdAt: ts("created_at").notNull().defaultNow(),
});
