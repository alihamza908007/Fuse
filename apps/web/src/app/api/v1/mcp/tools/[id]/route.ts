import { z } from "zod";
import { setMcpToolEnabled } from "@fuse/extensions";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { forbiddenResponse, mcpErrorResponse } from "../../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchBody = z.object({ enabled: z.boolean() }).strict();

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const body = PatchBody.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "enabled must be a boolean." } }, { status: 422 });
  }
  const { id } = await params;
  try {
    const result = await setMcpToolEnabled(id, body.data.enabled);
    await enqueueExtensionsJob(await getBoss(), {
      kind: "mcp_invalidate",
      serverId: result.serverId,
      revision: result.revision
    }).catch(() => undefined);
    return Response.json({ tool: result.tool });
  } catch (error) {
    return mcpErrorResponse(error);
  }
}
