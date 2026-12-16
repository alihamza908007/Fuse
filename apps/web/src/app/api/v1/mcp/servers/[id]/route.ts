import { z } from "zod";
import { McpTransportSchema } from "@fuse/contracts";
import { deleteMcpServer, redactedServerForResponse, updateMcpServer } from "@fuse/extensions";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { forbiddenResponse, mcpErrorResponse } from "../../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchBody = z.object({
  name: z.string().min(1).max(500).optional(),
  transport: McpTransportSchema.optional(),
  command: z.string().max(1000).nullable().optional(),
  args: z.array(z.string().max(500)).optional(),
  env: z.record(z.string(), z.string()).optional(),
  clearEnv: z.boolean().optional(),
  url: z.string().max(1000).nullable().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  clearHeaders: z.boolean().optional(),
  allowPrivateNetwork: z.boolean().optional(),
  enabled: z.boolean().optional()
}).strict();

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const body = PatchBody.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "Enter a valid MCP server update." } }, { status: 422 });
  }
  const { id } = await params;
  try {
    const result = await updateMcpServer(id, body.data);
    await enqueueExtensionsJob(await getBoss(), {
      kind: "mcp_invalidate",
      serverId: id,
      revision: result.server.revision
    }).catch(() => undefined);
    return Response.json({ server: redactedServerForResponse(result.server) });
  } catch (error) {
    return mcpErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const { id } = await params;
  try {
    await deleteMcpServer(id);
    await enqueueExtensionsJob(await getBoss(), { kind: "mcp_invalidate", serverId: id, revision: 0 }).catch(() => undefined);
    return Response.json({ deleted: true });
  } catch (error) {
    return mcpErrorResponse(error);
  }
}
