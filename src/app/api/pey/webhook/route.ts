import { getDb } from "@/lib/db";
import { createPeyWebhookHandler } from "@/lib/payments/webhook";
import { peyFromEnv } from "@/lib/pey/client";
import { clientIp, tooManyRequests, webhookBadSignatures } from "@/lib/rate-limit";

const handler = createPeyWebhookHandler({
  getDb,
  getSecret: () => process.env.PEY_WEBHOOK_SECRET,
  // Fallback when codiQrId matches no job: GET /transaction/{id} carries the QR id as payableId.
  lookupPayableId: async (transactionId) =>
    process.env.PEY_API_KEY ? (await peyFromEnv().getTransaction(transactionId)).payableId : undefined,
});

// Only bad signatures count: a validly signed payment is never refused (pey's retry policy is
// undocumented), while someone probing the endpoint is cut off after a few tries.
export async function POST(req: Request): Promise<Response> {
  const ip = clientIp(req.headers);
  const state = webhookBadSignatures.peek(ip);
  if (state.remaining === 0) return tooManyRequests(state.retryAfterS);
  const res = await handler(req);
  if (res.status === 401) webhookBadSignatures.hit(ip);
  return res;
}
