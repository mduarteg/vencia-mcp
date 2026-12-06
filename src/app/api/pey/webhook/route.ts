import { getDb } from "@/lib/db";
import { createPeyWebhookHandler } from "@/lib/payments/webhook";
import { peyFromEnv } from "@/lib/pey/client";

export const POST = createPeyWebhookHandler({
  getDb,
  getSecret: () => process.env.PEY_WEBHOOK_SECRET,
  // Fallback when codiQrId matches no job: GET /transaction/{id} carries the QR id as payableId.
  lookupPayableId: async (transactionId) =>
    process.env.PEY_API_KEY ? (await peyFromEnv().getTransaction(transactionId)).payableId : undefined,
});
