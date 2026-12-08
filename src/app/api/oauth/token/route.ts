import { getDb } from "@/lib/db";
import { createOAuthHandlers } from "@/lib/oauth/handlers";

const handlers = createOAuthHandlers(getDb);

export const POST = handlers.token;
export const OPTIONS = handlers.preflight;
