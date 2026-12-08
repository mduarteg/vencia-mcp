import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approveApproval } from "@/lib/approvals/service";
import { checkCredentials } from "@/lib/auth/users";
import { safeReturnPath } from "@/lib/auth/sessions";
import { auditLog, confirmations, jobs } from "@/lib/db/schema";
import { createMcpHandlers } from "@/lib/mcp/handler";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { createOAuthHandlers, metadataResponse } from "@/lib/oauth/handlers";
import { issueAuthorizationCode } from "@/lib/oauth/tokens";
import type { AppUser } from "@/lib/auth/users";
import type { Db } from "@/lib/payments/webhook";
import { createTestDb, truncateAll } from "./helpers/db";

const BASE = "https://vencia.test";
const RESOURCE = `${BASE}/api/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALLOWED = "5500000009";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  process.env.PUBLIC_BASE_URL = `${BASE}/`;
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => truncateAll(db));

const oauth = () => createOAuthHandlers(() => db);
const mcp = () => createMcpHandlers({ getDb: () => db, allowlist: () => [ALLOWED] });

function form(url: string, body: Record<string, string>) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

async function register(): Promise<string> {
  const res = await oauth().register(
    new Request(`${BASE}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
    }),
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function connect(user: AppUser) {
  const clientId = await register();
  const { verifier, challenge } = pkce();
  const code = await issueAuthorizationCode(db, { clientId, user, redirectUri: REDIRECT, codeChallenge: challenge, resource: RESOURCE });
  const res = await oauth().token(
    form(`${BASE}/api/oauth/token`, {
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  );
  expect(res.status).toBe(200);
  const tokens = (await res.json()) as { access_token: string; refresh_token: string };
  return { clientId, code, verifier, ...tokens };
}

async function mcpClient(accessToken: string) {
  const handlers = mcp();
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    fetch: async (input, init) => handlers.POST(new Request(input as string, init as RequestInit)),
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

describe("OAuth", () => {
  it("publishes metadata from PUBLIC_BASE_URL (trailing slash normalized)", async () => {
    const as = (await metadataResponse("authorization-server").json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/autorizar`,
      token_endpoint: `${BASE}/api/oauth/token`,
      registration_endpoint: `${BASE}/api/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
    const pr = (await metadataResponse("protected-resource").json()) as Record<string, unknown>;
    expect(pr).toMatchObject({ resource: RESOURCE, authorization_servers: [BASE] });
  });

  it("a code works once; reusing it revokes the tokens it produced", async () => {
    const { clientId, code, verifier, access_token } = await connect("owner");
    const again = await oauth().token(
      form(`${BASE}/api/oauth/token`, { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier }),
    );
    expect(again.status).toBe(400);
    const res = await mcp().POST(new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${access_token}` }, body: "{}" }));
    expect(res.status).toBe(401);
  });

  it("refresh rotates; reusing an old refresh token revokes the family", async () => {
    const { clientId, refresh_token } = await connect("owner");
    const r1 = await oauth().token(form(`${BASE}/api/oauth/token`, { grant_type: "refresh_token", refresh_token, client_id: clientId }));
    expect(r1.status).toBe(200);
    const fresh = (await r1.json()) as { access_token: string };
    const reuse = await oauth().token(form(`${BASE}/api/oauth/token`, { grant_type: "refresh_token", refresh_token, client_id: clientId }));
    expect(reuse.status).toBe(400);
    const res = await mcp().POST(new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${fresh.access_token}` }, body: "{}" }));
    expect(res.status).toBe(401);
  });

  it("revocation invalidates the access token", async () => {
    const { clientId, access_token } = await connect("owner");
    const res = await oauth().revoke(form(`${BASE}/api/oauth/revoke`, { token: access_token, client_id: clientId }));
    expect(res.status).toBe(200);
    const after = await mcp().POST(new Request(RESOURCE, { method: "POST", headers: { Authorization: `Bearer ${access_token}` }, body: "{}" }));
    expect(after.status).toBe(401);
  });

  it("rejects non-https redirect URIs at registration", async () => {
    const res = await oauth().register(
      new Request(`${BASE}/api/oauth/register`, { method: "POST", body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }) }),
    );
    expect(res.status).toBe(400);
  });
});

describe("/api/mcp", () => {
  it("without a token answers 401 with the protected resource metadata", async () => {
    const res = await mcp().POST(new Request(RESOURCE, { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource"`);
  });

  it("lists exactly the six tools", async () => {
    const { access_token } = await connect("owner");
    const client = await mcpClient(access_token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["cierre_del_dia", "cobrar_saldo", "crear_trabajo", "estado_aprobacion", "quien_me_debe", "ver_trabajo"],
    );
    expect(MCP_TOOLS).toHaveLength(6);
    for (const t of tools) expect(t.description!.length).toBeGreaterThan(40);
    await client.close();
  });

  it("crear_trabajo returns the approval link and creates nothing until approval", async () => {
    const { access_token } = await connect("owner");
    const client = await mcpClient(access_token);
    const res = await client.callTool({
      name: "crear_trabajo",
      arguments: { cliente: "Ana Ejemplo", telefono: "5500000001", descripcion: "Apartado de evento", total_mxn: 1200, anticipo_mxn: 400, vence: "2026-12-12" },
    });
    expect(res.isError).toBeFalsy();
    const out = res.structuredContent as { codigo: string; liga_aprobacion: string };
    expect(out.liga_aprobacion).toBe(`${BASE}/aprobar/${out.codigo}`);
    expect((res.content as { text: string }[])[0].text).toContain("Todavía no se hizo nada");
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(jobs);
    expect(n).toBe(0);

    const pending = await client.callTool({ name: "estado_aprobacion", arguments: { codigo: out.codigo } });
    expect(pending.structuredContent).toMatchObject({ estado: "PENDIENTE" });

    const pey = {
      createQr: async () => ({ id: "qr1", qrString: "codi-1", qrImage: undefined }),
      sendPush: async () => ({ transactionId: "x", codiId: "y" }),
    };
    await approveApproval({ db, pey }, out.codigo, "owner");
    const approved = await client.callTool({ name: "estado_aprobacion", arguments: { codigo: out.codigo } });
    expect(approved.structuredContent).toMatchObject({ estado: "APROBADA", trabajo_id: 1 });
    expect((approved.structuredContent as { liga_publica: string }).liga_publica).toMatch(new RegExp(`^${BASE}/t/`));

    const seen = await client.callTool({ name: "ver_trabajo", arguments: { cliente: "ana" } });
    expect(seen.structuredContent).toMatchObject({ trabajos: [{ trabajo_id: 1, saldo: "$1,200.00", estado: "esperando anticipo" }] });
    const owes = await client.callTool({ name: "quien_me_debe", arguments: {} });
    expect(owes.structuredContent).toMatchObject({ total_pendiente: "$1,200.00" });
    const closeDay = await client.callTool({ name: "cierre_del_dia", arguments: {} });
    expect(closeDay.isError).toBeFalsy();

    const audits = await db.select().from(auditLog);
    expect(audits.some((a) => a.action === "mcp.crear_trabajo")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("5500000001");
    await client.close();
  });

  it("the judge's limits reach the chat as tool errors", async () => {
    const { access_token } = await connect("judge");
    const client = await mcpClient(access_token);
    const res = await client.callTool({
      name: "crear_trabajo",
      arguments: { cliente: "Prueba", descripcion: "Paletas", total_mxn: 1200, anticipo_mxn: 0 },
    });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0].text).toContain("jurado");
    // Errors carry no structuredContent: clients validate it against the tool's outputSchema.
    expect(res.structuredContent).toBeUndefined();
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(confirmations);
    expect(n).toBe(0);
    await client.close();
  });
});

describe("login helpers", () => {
  it("an empty password in the environment never authenticates", () => {
    process.env.OWNER_PASSWORD = "";
    process.env.JUDGE_PASSWORD = "prueba-jurado";
    expect(checkCredentials("dueno", "")).toBeNull();
    expect(checkCredentials("dueno", "algo")).toBeNull();
    expect(checkCredentials("jurado", "prueba-jurado")).toBe("judge");
    expect(checkCredentials("JURADO ", "prueba-jurado")).toBe("judge");
    expect(checkCredentials("jurado", "otra")).toBeNull();
    expect(checkCredentials("admin", "prueba-jurado")).toBeNull();
  });

  it("return paths stay on this site", () => {
    expect(safeReturnPath("/aprobar/abc")).toBe("/aprobar/abc");
    expect(safeReturnPath("//evil.example")).toBe("/");
    expect(safeReturnPath("/\\evil.example")).toBe("/");
    expect(safeReturnPath("https://evil.example")).toBe("/");
  });
});
