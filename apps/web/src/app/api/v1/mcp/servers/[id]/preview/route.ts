import { previewMcpServer } from "@fuse/extensions";
import { isSameOriginMutation } from "../../../../../../../lib/local-origin";
import { forbiddenResponse, mcpErrorResponse } from "../../../../../../../lib/mcp-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return forbiddenResponse();
  const { id } = await params;
  try {
    const preview = await previewMcpServer(id);
    return Response.json(preview);
  } catch (error) {
    return mcpErrorResponse(error);
  }
}
