import { McpPermissionError } from "@fuse/extensions";

export function mcpErrorResponse(error: unknown): Response {
  if (error instanceof McpPermissionError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  console.error("MCP API error", { message: error instanceof Error ? error.message : "unknown" });
  return Response.json({ error: { code: "MCP_REQUEST_FAILED", message: "The MCP request could not be completed." } }, { status: 500 });
}

export function forbiddenResponse(): Response {
  return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
}
