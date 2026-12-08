import { getDb } from "@/lib/db";
import { createMcpHandlers } from "@/lib/mcp/handler";
import { peyFromEnv } from "@/lib/pey/client";

export const { POST, GET, DELETE, OPTIONS } = createMcpHandlers({
  getDb,
  // Only listTransactions is exposed: MCP tools read from pey, they never write.
  // Built lazily so a bad pey env var only makes the reconciliation unavailable, not every tool.
  getPey: () => (process.env.PEY_API_KEY ? { listTransactions: (opts) => peyFromEnv().listTransactions(opts) } : null),
});
