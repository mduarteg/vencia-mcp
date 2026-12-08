/** POST /api/mcp (adapted from MAE Virtual): stateless streamable HTTP, JSON responses, body limit. */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { judgePhoneAllowlist } from "@/lib/config";
import { corsPreflightResponse } from "@/lib/oauth/cors";
import type { Db } from "@/lib/payments/webhook";
import type { PeyLister } from "@/lib/reports";
import { MCP_METHODS, authenticateMcpRequest, withMcpCors } from "./auth";
import { createVenciaMcpServer } from "./server";

const MAX_REQUEST_BODY_BYTES = 256 * 1024;
const JSON_RPC_INTERNAL_ERROR = -32603;
const JSON_RPC_SERVER_ERROR = -32000;
const INTERNAL_ERROR_MESSAGE = "Algo salió mal de nuestro lado en VencIA. Intenta de nuevo en unos momentos.";

function jsonRpcError(status: number, code: number, message: string): Response {
  return withMcpCors(
    Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: { "Cache-Control": "no-store" } }),
  );
}

async function closeQuietly(target: { close: () => Promise<void> }): Promise<void> {
  try {
    await target.close();
  } catch {
    // already closed
  }
}

export interface McpHandlerDeps {
  getDb: () => Db;
  now?: () => Date;
  allowlist?: () => readonly string[];
  /** Read-only pey client for cierre_del_dia. Absent (tests) → the reconciliation is reported unavailable. */
  getPey?: () => PeyLister | null;
}

export function createMcpHandlers(deps: McpHandlerDeps) {
  async function POST(req: Request): Promise<Response> {
    const db = deps.getDb();
    let auth: Awaited<ReturnType<typeof authenticateMcpRequest>>;
    try {
      auth = await authenticateMcpRequest(db, req);
    } catch (err) {
      console.error(`mcp auth failed: ${(err as Error).message}`);
      return jsonRpcError(500, JSON_RPC_INTERNAL_ERROR, INTERNAL_ERROR_MESSAGE);
    }
    if (auth instanceof Response) return auth;

    const server = createVenciaMcpServer({
      user: auth.user,
      clientId: auth.clientId,
      db,
      now: deps.now ?? (() => new Date()),
      judgePhoneAllowlist: (deps.allowlist ?? judgePhoneAllowlist)(),
      pey: deps.getPey?.() ?? null,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    });
    try {
      await server.connect(transport);
      return withMcpCors(await transport.handleRequest(req, { authInfo: auth.authInfo }));
    } catch (err) {
      console.error(`mcp request failed: ${(err as Error).message}`);
      return jsonRpcError(500, JSON_RPC_INTERNAL_ERROR, INTERNAL_ERROR_MESSAGE);
    } finally {
      await closeQuietly(transport);
      await closeQuietly(server);
    }
  }

  function methodNotAllowed(): Response {
    const response = jsonRpcError(405, JSON_RPC_SERVER_ERROR, "Método no permitido.");
    response.headers.set("Allow", "POST");
    return response;
  }

  function OPTIONS(): Response {
    const response = corsPreflightResponse(MCP_METHODS);
    response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
    return response;
  }

  return { POST, GET: methodNotAllowed, DELETE: methodNotAllowed, OPTIONS };
}
