/** MCP server (adapted from MAE Virtual): one stateless server per request, closed tool allowlist. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ApprovalError } from "@/lib/approvals/service";
import { auditLog } from "@/lib/db/schema";
import { INTERNAL_ERROR_MESSAGE, ToolError, toToolResult } from "./errors";
import { MCP_TOOLS } from "./tools";
import type { AnyMcpTool, ToolContext } from "./types";

export const SERVER_VERSION = "1.0.0";
export const TOOL_TIMEOUT_MS = 45_000;

export const SERVER_INSTRUCTIONS = [
  "VencIA es el libro de trabajos de un negocio que cobra anticipo, recibe abonos libres y cobra el saldo al entregar, con CoDi (pey).",
  "La IA propone y la persona aprueba: crear_trabajo y cobrar_saldo no hacen nada por sí mismas; devuelven una liga de aprobación. Compártela tal cual y no la abras tú.",
  "No digas que un trabajo se creó o que un cobro se envió hasta que estado_aprobacion responda APROBADA con su resultado.",
  "Los montos se escriben en pesos mexicanos y las fechas en AAAA-MM-DD, hora de la Ciudad de México.",
  "Nunca pidas ni muestres datos bancarios (CLABE, banco). Los teléfonos se muestran enmascarados.",
].join("\n");

class ToolTimeoutError extends Error {}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolTimeoutError()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function toKnownError(err: unknown, tool: string): ToolError {
  if (err instanceof ToolError) return err;
  if (err instanceof ApprovalError) return new ToolError(err.code, err.message);
  if (err instanceof ToolTimeoutError) return new ToolError("INTERNAL", "VencIA tardó más de lo esperado. Intenta de nuevo.");
  console.error(`mcp tool ${tool} failed: ${err instanceof Error ? err.message : String(err)}`);
  return new ToolError("INTERNAL", INTERNAL_ERROR_MESSAGE);
}

/** Audit-safe copy of the input: phone numbers masked. */
function redactInput(input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  if (typeof out.telefono === "string") out.telefono = `•••${out.telefono.replace(/\D/g, "").slice(-4)}`;
  return out;
}

async function auditToolCall(ctx: ToolContext, tool: string, input: Record<string, unknown>, outcome: string, ms: number) {
  try {
    await ctx.db.insert(auditLog).values({
      actor: ctx.user,
      action: `mcp.${tool}`,
      payloadJson: { input: redactInput(input), clientId: ctx.clientId, durationMs: Math.round(ms) },
      result: outcome,
    });
  } catch (err) {
    console.error(`audit_log insert failed for mcp.${tool}: ${(err as Error).message}`);
  }
}

export async function runTool(
  tool: AnyMcpTool,
  input: Record<string, unknown>,
  ctx: ToolContext,
  timeoutMs = TOOL_TIMEOUT_MS,
): Promise<CallToolResult> {
  const started = performance.now();
  let outcome = "ok";
  try {
    const output = await withTimeout(tool.run(input, ctx), timeoutMs);
    const parsed = z.object(tool.outputSchema).safeParse(output);
    if (!parsed.success) {
      console.error(`mcp tool ${tool.name} output invalid at ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
      throw new ToolError("INTERNAL", INTERNAL_ERROR_MESSAGE);
    }
    return {
      content: [{ type: "text", text: tool.formatText(parsed.data) }],
      structuredContent: parsed.data,
    };
  } catch (err) {
    const error = toKnownError(err, tool.name);
    outcome = `error: ${error.code}`;
    return toToolResult(error);
  } finally {
    await auditToolCall(ctx, tool.name, input, outcome, performance.now() - started);
  }
}

export function createVenciaMcpServer(ctx: ToolContext, tools: readonly AnyMcpTool[] = MCP_TOOLS): McpServer {
  const server = new McpServer({ name: "vencia", version: SERVER_VERSION, title: "VencIA" }, { instructions: SERVER_INSTRUCTIONS });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      (input: Record<string, unknown>) => runTool(tool, input, ctx),
    );
  }
  return server;
}
