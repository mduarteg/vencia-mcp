import { getDb } from "@/lib/db";
import { createOAuthHandlers } from "@/lib/oauth/handlers";

const handlers = createOAuthHandlers(getDb);

export const POST = handlers.revoke;
export const OPTIONS = handlers.preflight;
