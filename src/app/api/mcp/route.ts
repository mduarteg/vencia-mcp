import { getDb } from "@/lib/db";
import { createMcpHandlers } from "@/lib/mcp/handler";
import { withMcpCors } from "@/lib/mcp/auth";
import { peyFromEnv } from "@/lib/pey/client";
import { clientIp, mcpLimiter, tooManyRequests } from "@/lib/rate-limit";

const handlers = createMcpHandlers({
  getDb,
  // Only listTransactions is exposed: MCP tools read from pey, they never write.
  // Built lazily so a bad pey env var only makes the reconciliation unavailable, not every tool.
  getPey: () => (process.env.PEY_API_KEY ? { listTransactions: (opts) => peyFromEnv().listTransactions(opts) } : null),
});

export async function POST(req: Request): Promise<Response> {
  const r = mcpLimiter.hit(clientIp(req.headers));
  if (!r.ok) return withMcpCors(tooManyRequests(r.retryAfterS));
  return handlers.POST(req);
}

export const { GET, DELETE, OPTIONS } = handlers;
