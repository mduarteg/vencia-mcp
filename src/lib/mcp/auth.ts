/** Bearer authentication for /api/mcp (adapted from MAE Virtual). */
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { mcpResourceUrl, oauthEndpoints } from "@/lib/config";
import type { AppUser } from "@/lib/auth/users";
import { withCors } from "@/lib/oauth/cors";
import { verifyAccessToken } from "@/lib/oauth/tokens";
import type { Db } from "@/lib/payments/webhook";

export const MCP_METHODS = "POST, OPTIONS";
export const JSON_RPC_UNAUTHORIZED_CODE = -32001;

const BEARER_PATTERN = /^Bearer(?:\s+(.*))?$/i;

export function withMcpCors(response: Response): Response {
  withCors(response, MCP_METHODS);
  response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  return response;
}

export function unauthorizedResponse(invalidToken: boolean): Response {
  const base = `Bearer resource_metadata="${oauthEndpoints().protectedResourceMetadata}"`;
  const message = invalidToken
    ? "La sesión con VencIA ya no es válida. Vuelve a conectar el asistente."
    : "Conecta VencIA para continuar.";
  return withMcpCors(
    Response.json(
      { jsonrpc: "2.0", error: { code: JSON_RPC_UNAUTHORIZED_CODE, message }, id: null },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": invalidToken ? `${base}, error="invalid_token"` : base,
          "Cache-Control": "no-store",
        },
      },
    ),
  );
}

function readBearerToken(req: Request): string | null | undefined {
  const header = req.headers.get("authorization");
  if (!header) return undefined;
  const match = BEARER_PATTERN.exec(header.trim());
  if (!match) return undefined;
  const token = match[1]?.trim() ?? "";
  return token.length > 0 ? token : null;
}

export type AuthenticatedMcpRequest = { user: AppUser; clientId: string; authInfo: AuthInfo };

export async function authenticateMcpRequest(db: Db, req: Request): Promise<AuthenticatedMcpRequest | Response> {
  const token = readBearerToken(req);
  if (token === undefined) return unauthorizedResponse(false);
  if (token === null) return unauthorizedResponse(true);
  const verified = await verifyAccessToken(db, token);
  const resource = mcpResourceUrl();
  if (!verified || verified.resource !== resource) return unauthorizedResponse(true);
  return {
    user: verified.user,
    clientId: verified.clientId,
    authInfo: { token, clientId: verified.clientId, scopes: ["vencia"], resource: new URL(resource), extra: { user: verified.user } },
  };
}
