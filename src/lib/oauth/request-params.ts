import { OAuthError } from "./errors";

export const MAX_OAUTH_BODY_BYTES = 16 * 1024;

const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
const JSON_CONTENT_TYPE = "application/json";

function mediaType(req: Request): string {
  const raw = req.headers.get("content-type") ?? "";
  const [type] = raw.split(";");
  return (type ?? "").trim().toLowerCase();
}

export async function readBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new OAuthError("invalid_request", "Request body is too large", { status: 413 });
  const buf = await req.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new OAuthError("invalid_request", "Request body is too large", { status: 413 });
  return new TextDecoder().decode(buf);
}

function parseForm(raw: string): Record<string, string> {
  const params = new Map<string, string>();
  const seen = new Set<string>();
  for (const [key, value] of new URLSearchParams(raw)) {
    if (seen.has(key)) throw new OAuthError("invalid_request", "Request parameters must not be repeated");
    seen.add(key);
    if (value.length > 0) params.set(key, value);
  }
  return Object.fromEntries(params);
}

function parseJson(raw: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OAuthError("invalid_request", "Request body must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OAuthError("invalid_request", "Request body must be a JSON object");
  }
  const params = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") throw new OAuthError("invalid_request", "Request parameters must be strings");
    if (value.length > 0) params.set(key, value);
  }
  return Object.fromEntries(params);
}

export async function readOAuthParams(req: Request): Promise<Record<string, string>> {
  const type = mediaType(req);
  if (type !== "" && type !== FORM_CONTENT_TYPE && type !== JSON_CONTENT_TYPE) {
    throw new OAuthError("invalid_request", "Unsupported content type");
  }
  const raw = await readBodyWithLimit(req, MAX_OAUTH_BODY_BYTES);
  return type === JSON_CONTENT_TYPE ? parseJson(raw) : parseForm(raw);
}
