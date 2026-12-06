CREATE TYPE "public"."job_status" AS ENUM('AWAITING_DEPOSIT', 'ACTIVE', 'PAID_OFF', 'CANCELED');--> statement-breakpoint
CREATE TYPE "public"."payment_kind" AS ENUM('DEPOSIT', 'INSTALLMENT', 'BALANCE', 'OVERPAYMENT', 'ORPHAN');--> statement-breakpoint
CREATE TYPE "public"."payment_source" AS ENUM('CODI_QR', 'CODI_PUSH', 'CASH');--> statement-breakpoint
CREATE TYPE "public"."push_charge_status" AS ENUM('SENT', 'PAID', 'EXPIRED');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"payload_json" jsonb,
	"result" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "clients_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"phone_10" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "confirmations" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "confirmations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"action" text NOT NULL,
	"payload_json" jsonb NOT NULL,
	"actor" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "confirmations_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"client_id" integer NOT NULL,
	"description" text NOT NULL,
	"total_cents" integer NOT NULL,
	"deposit_cents" integer DEFAULT 0 NOT NULL,
	"due_on" date,
	"status" "job_status" DEFAULT 'AWAITING_DEPOSIT' NOT NULL,
	"pey_qr_id" text,
	"qr_string" text,
	"qr_png_b64" text,
	"num_ref" text,
	"public_token" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_off_at" timestamp with time zone,
	CONSTRAINT "jobs_pey_qr_id_unique" UNIQUE("pey_qr_id"),
	CONSTRAINT "jobs_public_token_unique" UNIQUE("public_token"),
	CONSTRAINT "jobs_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "jobs_total_positive" CHECK ("jobs"."total_cents" > 0),
	CONSTRAINT "jobs_deposit_range" CHECK ("jobs"."deposit_cents" >= 0 AND "jobs"."deposit_cents" <= "jobs"."total_cents")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job_id" integer,
	"pey_transaction_id" text,
	"source" "payment_source" NOT NULL,
	"kind" "payment_kind" NOT NULL,
	"amount_cents" integer NOT NULL,
	"applied_cents" integer NOT NULL,
	"overpayment_cents" integer DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"raw_json" jsonb,
	CONSTRAINT "payments_pey_transaction_id_unique" UNIQUE("pey_transaction_id"),
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount_cents" > 0),
	CONSTRAINT "payments_split" CHECK ("payments"."applied_cents" >= 0 AND "payments"."overpayment_cents" >= 0 AND "payments"."applied_cents" + "payments"."overpayment_cents" = "payments"."amount_cents"),
	CONSTRAINT "payments_orphan_without_job" CHECK (("payments"."kind" = 'ORPHAN') = ("payments"."job_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "push_charges" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "push_charges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job_id" integer NOT NULL,
	"amount_cents" integer NOT NULL,
	"pey_transaction_id" text,
	"codi_id" text,
	"expires_at" timestamp with time zone,
	"status" "push_charge_status" DEFAULT 'SENT' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_charges_pey_transaction_id_unique" UNIQUE("pey_transaction_id"),
	CONSTRAINT "push_charges_amount_positive" CHECK ("push_charges"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "webhook_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"webhook_id" text NOT NULL,
	"type" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	"raw_json" jsonb,
	CONSTRAINT "webhook_events_webhook_id_unique" UNIQUE("webhook_id")
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_charges" ADD CONSTRAINT "push_charges_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_client_idx" ON "jobs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "payments_job_idx" ON "payments" USING btree ("job_id");