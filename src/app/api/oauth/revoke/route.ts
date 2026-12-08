import { getDb } from "@/lib/db";
import { createOAuthHandlers } from "@/lib/oauth/handlers";
import { oauthLimiter, withRateLimit } from "@/lib/rate-limit";

const handlers = createOAuthHandlers(getDb);

export const POST = withRateLimit(oauthLimiter, handlers.revoke, "oauth.revoke");
export const OPTIONS = handlers.preflight;
