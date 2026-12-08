/**
 * Public URLs. Issuer, resource and links always come from PUBLIC_BASE_URL, never from the
 * request's Host header (a forged host must not change what tokens are valid for).
 */
export function publicBaseUrl(): string {
  const raw = process.env.PUBLIC_BASE_URL?.trim();
  if (!raw) throw new Error("PUBLIC_BASE_URL is not set");
  return raw.replace(/\/+$/, "");
}

export const MCP_PATH = "/api/mcp";

export function oauthIssuer(): string {
  return publicBaseUrl();
}

export function mcpResourceUrl(): string {
  return `${publicBaseUrl()}${MCP_PATH}`;
}

export const oauthEndpoints = () => {
  const base = publicBaseUrl();
  return {
    authorization: `${base}/autorizar`,
    token: `${base}/api/oauth/token`,
    registration: `${base}/api/oauth/register`,
    revocation: `${base}/api/oauth/revoke`,
    protectedResourceMetadata: `${base}/.well-known/oauth-protected-resource`,
  };
};

export function approvalUrl(code: string): string {
  return `${publicBaseUrl()}/aprobar/${encodeURIComponent(code)}`;
}

export function jobPublicUrl(publicToken: string): string {
  return `${publicBaseUrl()}/t/${encodeURIComponent(publicToken)}`;
}

/** JUDGE_PHONE_ALLOWLIST: comma-separated 10-digit numbers. */
export function judgePhoneAllowlist(): string[] {
  return (process.env.JUDGE_PHONE_ALLOWLIST ?? "")
    .split(",")
    .map((p) => p.replace(/\D/g, ""))
    .filter((p) => /^[0-9]{10}$/.test(p));
}
