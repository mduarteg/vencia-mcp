import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type ToolErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "NOT_ALLOWED"
  | "LIMIT_REACHED"
  | "EXPIRED"
  | "ALREADY_DECIDED"
  | "INTERNAL";

export const INTERNAL_ERROR_MESSAGE = "Algo salió mal de nuestro lado en VencIA. Intenta de nuevo en unos momentos.";

/** message is Spanish: the model relays it to the person. */
export class ToolError extends Error {
  override name = "ToolError";
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * No structuredContent: tools declare an outputSchema, and some clients (MCP Inspector) validate
 * structuredContent against it even when isError is set, rejecting the error as invalid.
 */
export function toToolResult(error: ToolError): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: error.message }],
  };
}
