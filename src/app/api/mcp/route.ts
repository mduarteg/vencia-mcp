import { getDb } from "@/lib/db";
import { createMcpHandlers } from "@/lib/mcp/handler";

export const { POST, GET, DELETE, OPTIONS } = createMcpHandlers({ getDb });
