import { db } from "@fuse/database";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../../../lib/local-origin";
import { forbiddenResponse } from "../../../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const { id } = await params;
  const server = await db.mcpServer.findUnique({
    where: { id },
    select: { id: true, authorizedAt: true, revision: true, configHash: true }
  });
  if (!server) {
    return Response.json({ error: { code: "MCP_SERVER_NOT_FOUND", message: "MCP server not found." } }, { status: 404 });
  }
  if (!server.authorizedAt) {
    return Response.json({ error: { code: "AUTHORIZATION_REQUIRED", message: "Authorize this MCP server before testing it." } }, { status: 409 });
  }
  await enqueueExtensionsJob(await getBoss(), {
    kind: "mcp_test",
    serverId: server.id,
    revision: server.revision,
    configHash: server.configHash
  });
  return Response.json({ accepted: true }, { status: 202 });
}
