export const CONNECTOR_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function corsHeaders(methods?: string): Record<string, string> {
  return methods
    ? { ...CONNECTOR_CORS_HEADERS, "Access-Control-Allow-Methods": methods }
    : { ...CONNECTOR_CORS_HEADERS };
}

export function withCors(response: Response, methods?: string): Response {
  for (const [name, value] of Object.entries(corsHeaders(methods))) {
    response.headers.set(name, value);
  }
  return response;
}

export function corsPreflightResponse(methods?: string): Response {
  return new Response(null, { status: 204, headers: corsHeaders(methods) });
}
