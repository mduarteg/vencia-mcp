/** Dynamic client registration (RFC 7591): public clients only, PKCE required. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { randomToken } from "@/lib/crypto";
import { oauthClients } from "@/lib/db/schema";
import type { Db } from "@/lib/payments/webhook";
import { OAuthError } from "./errors";
import { isAllowedRedirectUri } from "./redirect-uri";

export type OAuthClient = typeof oauthClients.$inferSelect;

export const SUPPORTED_RESPONSE_TYPES = ["code"] as const;
export const SUPPORTED_GRANT_TYPES = ["authorization_code", "refresh_token"] as const;
export const MAX_REDIRECT_URIS = 10;
export const MAX_CLIENT_NAME_LENGTH = 100;

const dynamicClientSchema = z.object({
  client_name: z.string().optional(),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z
    .array(z.enum(SUPPORTED_GRANT_TYPES))
    .refine((types) => types.includes("authorization_code"))
    .optional(),
  response_types: z.array(z.enum(SUPPORTED_RESPONSE_TYPES)).min(1).optional(),
});

export function sanitizeClientName(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function validateRedirectUris(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a non-empty array");
  }
  if (!value.every((uri): uri is string => typeof uri === "string")) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must contain strings");
  }
  const unique = [...new Set(value)];
  if (unique.length > MAX_REDIRECT_URIS) {
    throw new OAuthError("invalid_redirect_uri", `redirect_uris accepts at most ${MAX_REDIRECT_URIS} entries`);
  }
  if (unique.some((uri) => !isAllowedRedirectUri(uri))) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must use https or an http loopback host");
  }
  return unique;
}

function hostnameOf(uri: string): string {
  try {
    return new URL(uri).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export async function registerDynamicClient(db: Db, metadata: unknown) {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    throw new OAuthError("invalid_client_metadata", "Client metadata must be a JSON object");
  }
  const redirectUris = validateRedirectUris((metadata as Record<string, unknown>).redirect_uris);
  const parsed = dynamicClientSchema.safeParse(metadata);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new OAuthError("invalid_client_metadata", typeof field === "string" ? `Invalid ${field}` : "Invalid client metadata");
  }
  const fields = parsed.data;
  const sanitized = sanitizeClientName(fields.client_name ?? "");
  if (sanitized.length > MAX_CLIENT_NAME_LENGTH) {
    throw new OAuthError("invalid_client_metadata", `client_name must be at most ${MAX_CLIENT_NAME_LENGTH} characters`);
  }
  const name = sanitized || hostnameOf(redirectUris[0]!) || "Asistente";

  const [row] = await db
    .insert(oauthClients)
    .values({ clientId: randomToken("vencia_client_", 24), name, redirectUris })
    .returning();

  return {
    client_id: row.clientId,
    client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
    client_name: row.name,
    redirect_uris: row.redirectUris,
    grant_types: fields.grant_types ? [...new Set(fields.grant_types)] : [...SUPPORTED_GRANT_TYPES],
    response_types: fields.response_types ? [...new Set(fields.response_types)] : [...SUPPORTED_RESPONSE_TYPES],
    token_endpoint_auth_method: "none" as const,
  };
}

export async function findClient(db: Db, clientId: string): Promise<OAuthClient | null> {
  if (clientId.length > 200) return null;
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
  return row ?? null;
}

/**
 * Public clients authenticate by client_id alone (PKCE protects the code). A client that sends
 * a secret or Basic credentials is refused: none were ever issued.
 */
export async function authenticatePublicClient(
  db: Db,
  headers: Headers,
  params: Record<string, string>,
): Promise<OAuthClient> {
  const header = headers.get("authorization")?.trim() ?? "";
  let clientId = params.client_id;
  if (/^basic\s/i.test(header)) {
    try {
      const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      const basicId = decodeURIComponent((colon === -1 ? decoded : decoded.slice(0, colon)).replace(/\+/g, "%20"));
      const basicSecret = colon === -1 ? "" : decoded.slice(colon + 1);
      if (basicSecret.length > 0) throw new Error("secret");
      if (clientId !== undefined && clientId !== basicId) throw new Error("mismatch");
      clientId = basicId;
    } catch {
      throw new OAuthError("invalid_client", "Client authentication failed", { basicAuth: true });
    }
  }
  if (params.client_secret !== undefined) throw new OAuthError("invalid_client", "Client authentication failed");
  if (!clientId) throw new OAuthError("invalid_client", "Client authentication failed");
  const client = await findClient(db, clientId);
  if (!client) throw new OAuthError("invalid_client", "Client authentication failed");
  return client;
}
