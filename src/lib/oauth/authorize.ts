/** Validation of /autorizar requests (adapted from MAE Virtual). */
import { mcpResourceUrl } from "@/lib/config";
import type { Db } from "@/lib/payments/webhook";
import { findClient, type OAuthClient } from "./clients";
import { buildRedirectError, type OAuthErrorCode } from "./errors";
import { isValidS256Challenge } from "./pkce";
import { matchesRegisteredRedirect } from "./redirect-uri";

export type AuthorizeParams = {
  responseType: string | null;
  clientId: string | null;
  redirectUri: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  state: string | null;
  scope: string | null;
  resource: string | null;
};

export type ValidatedAuthorizeRequest = {
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
};

export type AuthorizeValidation =
  | { kind: "invalid_client" }
  | { kind: "invalid_redirect_uri" }
  | { kind: "redirect"; redirectTo: string }
  | { kind: "ok"; request: ValidatedAuthorizeRequest };

export const MAX_STATE_LENGTH = 500;
const DUPLICATE_PARAM = "\u0000duplicate";

const PARAM_NAMES = {
  responseType: "response_type",
  clientId: "client_id",
  redirectUri: "redirect_uri",
  codeChallenge: "code_challenge",
  codeChallengeMethod: "code_challenge_method",
  state: "state",
  scope: "scope",
  resource: "resource",
} as const satisfies Record<keyof AuthorizeParams, string>;

type ParamKey = keyof AuthorizeParams;
const PARAM_KEYS = Object.keys(PARAM_NAMES) as ParamKey[];
const UNTRUSTED_KEYS: readonly ParamKey[] = ["clientId", "redirectUri"];

function readValues(input: URLSearchParams | Record<string, string | string[] | undefined>, name: string): string[] {
  if (input instanceof URLSearchParams) return input.getAll(name);
  const value = input[name];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function readParam(values: string[], key: ParamKey): string | null {
  const untrusted = UNTRUSTED_KEYS.includes(key);
  if (values.length === 0) return null;
  if (values.length > 1) return untrusted ? null : DUPLICATE_PARAM;
  const value = values[0]!;
  if (untrusted && value.length === 0) return null;
  return value;
}

export function readAuthorizeParams(
  input: URLSearchParams | Record<string, string | string[] | undefined>,
): AuthorizeParams {
  const entries = PARAM_KEYS.map((key) => [key, readParam(readValues(input, PARAM_NAMES[key]), key)] as const);
  return Object.fromEntries(entries) as AuthorizeParams;
}

export function toAuthorizeSearchParams(params: AuthorizeParams): URLSearchParams {
  const search = new URLSearchParams();
  for (const key of PARAM_KEYS) {
    const value = params[key];
    if (value !== null) search.set(PARAM_NAMES[key], value);
  }
  return search;
}

function forwardableState(state: string | null): string | undefined {
  if (state === null || state === DUPLICATE_PARAM || state.length > MAX_STATE_LENGTH) return undefined;
  return state.length > 0 ? state : undefined;
}

function checkRequest(
  params: AuthorizeParams,
): { ok: false; code: OAuthErrorCode; description: string } | { ok: true; codeChallenge: string } {
  const reject = (code: OAuthErrorCode, description: string) => ({ ok: false as const, code, description });
  if (PARAM_KEYS.some((key) => params[key] === DUPLICATE_PARAM)) return reject("invalid_request", "Duplicate request parameter");
  if (params.state !== null && params.state.length > MAX_STATE_LENGTH) return reject("invalid_request", "state is too long");
  if (params.responseType !== "code") return reject("unsupported_response_type", "response_type must be code");
  if (params.codeChallengeMethod !== "S256") return reject("invalid_request", "code_challenge_method must be S256");
  const codeChallenge = params.codeChallenge;
  if (codeChallenge === null || !isValidS256Challenge(codeChallenge)) return reject("invalid_request", "Invalid code_challenge");
  // A single implicit scope: whatever a client asks for, it gets the same tools.
  if (params.resource !== null && params.resource !== mcpResourceUrl()) return reject("invalid_target", "Unknown resource");
  return { ok: true, codeChallenge };
}

export async function validateAuthorizeRequest(db: Db, params: AuthorizeParams): Promise<AuthorizeValidation> {
  if (!params.clientId) return { kind: "invalid_client" };
  const client = await findClient(db, params.clientId);
  if (!client) return { kind: "invalid_client" };

  const redirectUri = params.redirectUri;
  if (!redirectUri || !matchesRegisteredRedirect(client.redirectUris, redirectUri)) {
    return { kind: "invalid_redirect_uri" };
  }

  const state = forwardableState(params.state);
  const check = checkRequest(params);
  if (!check.ok) {
    return { kind: "redirect", redirectTo: buildRedirectError(redirectUri, check.code, check.description, state) };
  }
  return {
    kind: "ok",
    request: {
      client,
      redirectUri,
      codeChallenge: check.codeChallenge,
      state: state ?? null,
      resource: params.resource ?? mcpResourceUrl(),
    },
  };
}
