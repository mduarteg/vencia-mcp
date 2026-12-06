/**
 * pey webhooks: Standard Webhooks signature check and payload schemas.
 * Docs: https://docs.pey.mx/en/docs/webhooks/introduction/ (the OpenAPI spec has no webhooks section).
 *
 * The signature is checked over the raw body, before any JSON parsing.
 */
import { Webhook, WebhookVerificationError } from "standardwebhooks";
import { z } from "zod";

/** Metadata key VencIA writes when creating a job's QR; pey returns it under metadata.externalMetadata. */
export const JOB_ID_METADATA_KEY = "job_id";

export type VerifyResult =
  | { ok: true; webhookId: string }
  | { ok: false; reason: "missing_headers" | "invalid_signature" };

/**
 * Verifies the webhook-id / webhook-timestamp / webhook-signature headers against the raw body.
 * Rejects stale or future timestamps (Standard Webhooks tolerance: 5 minutes).
 */
export function verifyPeyWebhook(rawBody: string, headers: Headers, secret: string): VerifyResult {
  if (!secret) throw new Error("webhook secret is empty");
  const webhookId = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signature = headers.get("webhook-signature");
  if (!webhookId || !timestamp || !signature) return { ok: false, reason: "missing_headers" };
  try {
    new Webhook(secret).verify(rawBody, {
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": signature,
    });
    return { ok: true, webhookId };
  } catch (err) {
    if (err instanceof WebhookVerificationError) return { ok: false, reason: "invalid_signature" };
    throw err;
  }
}

// ---------- payloads ----------

const scalarId = z.union([z.string(), z.number()]).transform((v) => String(v));

// Only what the ledger reads is required; everything else stays in raw_json (looseObject).
// No real delivery has been seen yet, so optional fields also accept null.
const metadataSchema = z
  .looseObject({
    externalMetadata: z.record(z.string(), z.unknown()).nullish(),
  })
  .nullish();

const basePaymentSchema = {
  amount: z.number().positive(),
  datePaid: z.number().int().positive(),
  metadata: metadataSchema,
  numRef: scalarId.nullish(),
  transactionId: z.string().min(1),
};

export const qrPaymentReceivedSchema = z.looseObject({
  ...basePaymentSchema,
  type: z.literal("codi.qr.payment_received"),
  codiQrId: z.string().nullish(),
});

export const pushPaymentReceivedSchema = z.looseObject({
  ...basePaymentSchema,
  type: z.literal("codi.pn.payment_received"),
});

export const paymentReceivedSchema = z.discriminatedUnion("type", [
  qrPaymentReceivedSchema,
  pushPaymentReceivedSchema,
]);

export type PaymentReceivedEvent = z.output<typeof paymentReceivedSchema>;

export const PAYMENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "codi.qr.payment_received",
  "codi.pn.payment_received",
]);

/** Job id VencIA stored in the QR metadata, if present and well formed. */
export function jobIdFromMetadata(event: PaymentReceivedEvent): number | null {
  const raw = event.metadata?.externalMetadata?.[JOB_ID_METADATA_KEY];
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
