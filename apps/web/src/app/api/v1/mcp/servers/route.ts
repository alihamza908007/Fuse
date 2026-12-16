import { McpServerInputSchema } from "@fuse/contracts";
import { db } from "@fuse/database";
import { createMcpServer, redactedServerForResponse } from "@fuse/extensions";
import { isSameOriginMutation } from "../../../../../lib/local-origin";
import { forbiddenResponse, mcpErrorResponse } from "../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const servers = await db.mcpServer.findMany({
    orderBy: { createdAt: "asc" },
    include: { tools: { orderBy: { name: "asc" } } }
  });
  return Response.json({ servers: servers.map((server) => redactedServerForResponse(server)) });
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const body = McpServerInputSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "Enter a valid MCP server configuration." } }, { status: 422 });
  }
  try {
    const server = await createMcpServer(body.data);
    return Response.json({ server: redactedServerForResponse(server) }, { status: 201 });
  } catch (error) {
    return mcpErrorResponse(error);
  }
}
