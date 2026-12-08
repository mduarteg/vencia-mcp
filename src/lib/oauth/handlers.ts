/** OAuth endpoints (adapted from MAE Virtual): registration, token, revocation, metadata. */
import { authenticatePublicClient, registerDynamicClient } from "./clients";
import { corsPreflightResponse, withCors } from "./cors";
import { OAuthError, oauthErrorResponse } from "./errors";
import { authorizationServerMetadata, OAUTH_SCOPE, protectedResourceMetadata } from "./metadata";
import { readBodyWithLimit, readOAuthParams } from "./request-params";
import { exchangeAuthorizationCode, revokeToken, rotateRefreshToken } from "./tokens";
import type { Db } from "@/lib/payments/webhook";

const POST_METHODS = "POST, OPTIONS";
const GET_METHODS = "GET, OPTIONS";
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

async function guarded(name: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return withCors(await fn(), POST_METHODS);
  } catch (err) {
    if (err instanceof OAuthError) return withCors(oauthErrorResponse(err), POST_METHODS);
    console.error(`oauth ${name} failed: ${(err as Error).message}`);
    return withCors(oauthErrorResponse(new OAuthError("server_error", "Unexpected error")), POST_METHODS);
  }
}

function requireParam(params: Record<string, string>, name: string): string {
  const value = params[name];
  if (!value) throw new OAuthError("invalid_request", `Missing ${name}`);
  return value;
}

export function createOAuthHandlers(getDb: () => Db) {
  const register = (req: Request) =>
    guarded("register", async () => {
      const raw = await readBodyWithLimit(req, 16 * 1024);
      let metadata: unknown;
      try {
        metadata = JSON.parse(raw);
      } catch {
        throw new OAuthError("invalid_client_metadata", "Request body must be valid JSON");
      }
      return Response.json(await registerDynamicClient(getDb(), metadata), { status: 201, headers: NO_STORE });
    });

  const token = (req: Request) =>
    guarded("token", async () => {
      const db = getDb();
      const params = await readOAuthParams(req);
      const client = await authenticatePublicClient(db, req.headers, params);
      const grantType = params.grant_type;
      if (!grantType) throw new OAuthError("invalid_request", "Missing grant_type");
      let pair;
      if (grantType === "authorization_code") {
        pair = await exchangeAuthorizationCode(db, {
          code: requireParam(params, "code"),
          clientId: client.clientId,
          redirectUri: requireParam(params, "redirect_uri"),
          codeVerifier: requireParam(params, "code_verifier"),
          resource: params.resource,
        });
      } else if (grantType === "refresh_token") {
        pair = await rotateRefreshToken(db, { refreshToken: requireParam(params, "refresh_token"), clientId: client.clientId });
      } else {
        throw new OAuthError("unsupported_grant_type", "Unsupported grant_type");
      }
      return Response.json(
        {
          access_token: pair.accessToken,
          token_type: "Bearer",
          expires_in: pair.expiresIn,
          refresh_token: pair.refreshToken,
          scope: OAUTH_SCOPE,
        },
        { status: 200, headers: NO_STORE },
      );
    });

  const revoke = (req: Request) =>
    guarded("revoke", async () => {
      const db = getDb();
      const params = await readOAuthParams(req);
      const client = await authenticatePublicClient(db, req.headers, params);
      await revokeToken(db, requireParam(params, "token"), client.clientId);
      return new Response(null, { status: 200, headers: NO_STORE });
    });

  return { register, token, revoke, preflight: () => corsPreflightResponse(POST_METHODS) };
}

export function metadataResponse(kind: "authorization-server" | "protected-resource"): Response {
  const body = kind === "authorization-server" ? authorizationServerMetadata() : protectedResourceMetadata();
  return withCors(Response.json(body, { headers: { "Cache-Control": "public, max-age=300" } }), GET_METHODS);
}

export const metadataPreflight = () => corsPreflightResponse(GET_METHODS);
