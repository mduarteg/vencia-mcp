import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { AppUser } from "@/lib/auth/users";
import type { Db } from "@/lib/payments/webhook";
import type { PeyLister } from "@/lib/reports";

export interface ToolContext {
  user: AppUser;
  /** OAuth client that holds the token. */
  clientId: string;
  db: Db;
  now: () => Date;
  judgePhoneAllowlist: readonly string[];
  /** Read-only pey access for the close's reconciliation; null when the API key is not configured. */
  pey?: PeyLister | null;
}

export type McpTool<I extends z.ZodRawShape, O extends z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  inputSchema: I;
  outputSchema: O;
  annotations: ToolAnnotations;
  run: (input: z.infer<z.ZodObject<I>>, ctx: ToolContext) => Promise<z.infer<z.ZodObject<O>>>;
  formatText: (output: z.infer<z.ZodObject<O>>) => string;
};

export type AnyMcpTool = McpTool<z.ZodRawShape, z.ZodRawShape>;

export function defineTool<I extends z.ZodRawShape, O extends z.ZodRawShape>(tool: McpTool<I, O>): AnyMcpTool {
  return tool as unknown as AnyMcpTool;
}
