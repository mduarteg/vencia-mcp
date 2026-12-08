export const OAUTH_ERROR_CODES = [
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
  "invalid_redirect_uri",
  "invalid_client_metadata",
  "unsupported_response_type",
  "invalid_target",
] as const;

export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number];

function defaultStatus(error: OAuthErrorCode): number {
  if (error === "invalid_client") return 401;
  if (error === "server_error") return 500;
  if (error === "temporarily_unavailable") return 503;
  return 400;
}

export class OAuthError extends Error {
  readonly error: OAuthErrorCode;
  readonly description: string;
  readonly status: number;
  readonly basicAuth: boolean;

  constructor(
    error: OAuthErrorCode,
    description: string,
    options?: { status?: number; basicAuth?: boolean },
  ) {
    super(description);
    this.name = "OAuthError";
    this.error = error;
    this.description = description;
    this.status = options?.status ?? defaultStatus(error);
    this.basicAuth = options?.basicAuth ?? false;
  }
}

export function oauthErrorResponse(err: OAuthError): Response {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    Pragma: "no-cache",
  };
  if (err.error === "invalid_client" && err.basicAuth) {
    headers["WWW-Authenticate"] = 'Basic realm="VencIA"';
  }
  return Response.json(
    { error: err.error, error_description: err.description },
    { status: err.status, headers },
  );
}

export function buildRedirectError(
  redirectUri: string,
  error: OAuthErrorCode,
  description?: string,
  state?: string,
): string {
  const url = new URL(redirectUri);
  url.searchParams.set("error", error);
  if (description) url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  return url.toString();
}
