import { mcpResourceUrl, oauthEndpoints, oauthIssuer } from "@/lib/config";
import { SUPPORTED_GRANT_TYPES, SUPPORTED_RESPONSE_TYPES } from "./clients";

export const OAUTH_SCOPE = "vencia";

export function authorizationServerMetadata() {
  const e = oauthEndpoints();
  return {
    issuer: oauthIssuer(),
    authorization_endpoint: e.authorization,
    token_endpoint: e.token,
    registration_endpoint: e.registration,
    revocation_endpoint: e.revocation,
    response_types_supported: [...SUPPORTED_RESPONSE_TYPES],
    grant_types_supported: [...SUPPORTED_GRANT_TYPES],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [OAUTH_SCOPE],
  };
}

export function protectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [oauthIssuer()],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "VencIA",
  };
}
