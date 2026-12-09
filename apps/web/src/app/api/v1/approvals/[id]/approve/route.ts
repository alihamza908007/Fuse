import { loadEnv } from "@fuse/config";
import { decideApproval } from "@fuse/tasks";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { enqueueTaskById } from "../../../../../../lib/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const { id } = await params;
  try {
    const approval = await decideApproval({
      approvalId: id,
      decision: "approve",
      ttlHours: loadEnv().FUSE_APPROVAL_TTL_HOURS
    });
    if (approval.taskId) await enqueueTaskById(approval.taskId).catch(() => undefined);
    return Response.json({ approval });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The approval could not be decided.";
    return Response.json({ error: { code: "APPROVAL_INVALID", message } }, { status: 409 });
  }
}
