import { loadEnv } from "@fuse/config";
import { decideApproval } from "@fuse/tasks";
import { enqueueTaskById } from "../../../../../../lib/tasks";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; decision: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  const { id, decision } = await params;
  if (decision !== "approve" && decision !== "reject") return Response.json({ error: { code: "INVALID_DECISION", message: "Use approve or reject." } }, { status: 404 });
  try {
    const approval = await decideApproval({ approvalId: id, decision, ttlHours: loadEnv().FUSE_APPROVAL_TTL_HOURS });
    if (decision === "approve" && approval.taskId) {
      try {
        await enqueueTaskById(approval.taskId).catch(() => undefined);
      } catch {
        return Response.json({ error: { code: "QUEUE_UNAVAILABLE", message: "Approval was saved. The task will be retried automatically." }, approval }, { status: 503 });
      }
    }
    return Response.json({ approval });
  } catch {
    return Response.json({ error: { code: "APPROVAL_CONFLICT", message: "This approval could not be decided." } }, { status: 409 });
  }
}
