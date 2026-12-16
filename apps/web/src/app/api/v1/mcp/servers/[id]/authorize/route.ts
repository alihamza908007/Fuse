import { McpAuthorizationSchema } from "@fuse/contracts";
import { authorizeMcpServer, redactedServerForResponse } from "@fuse/extensions";
import { isSameOriginMutation } from "../../../../../../../lib/local-origin";
import { forbiddenResponse, mcpErrorResponse } from "../../../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const body = McpAuthorizationSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "Explicit confirmation and a current preview token are required." } }, { status: 422 });
  }
  const { id } = await params;
  try {
    const server = await authorizeMcpServer(id, body.data);
    return Response.json({ server: redactedServerForResponse(server) });
  } catch (error) {
    return mcpErrorResponse(error);
  }
}
