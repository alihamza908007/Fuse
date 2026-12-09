import { loadEnv } from "@fuse/config";
import { db } from "@fuse/database";
import { decideApproval } from "@fuse/tasks";
import { enqueueTaskFromWeb } from "../../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; decision: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const { id, decision } = await params;
  if (decision !== "approve" && decision !== "reject") return Response.json({ error: { code: "INVALID_DECISION", message: "Use approve or reject." } }, { status: 404 });
  try {
    const approval = await decideApproval({ approvalId: id, decision, ttlHours: loadEnv().FUSE_APPROVAL_TTL_HOURS });
    if (decision === "approve" && approval.taskId) {
      const task = await db.task.findUnique({ where: { id: approval.taskId }, select: { id: true, priority: true } });
      if (task) {
        try {
          await enqueueTaskFromWeb(task.id, task.priority);
        } catch {
          return Response.json({ error: { code: "QUEUE_UNAVAILABLE", message: "Approval was saved. The task will be retried automatically." }, approval }, { status: 503 });
        }
      }
    }
    return Response.json({ approval });
  } catch (error) {
    const current = await db.approval.findUnique({ where: { id }, select: { id: true, status: true } }).catch(() => null);
    if (!current) return Response.json({ error: { code: "APPROVAL_NOT_FOUND", message: "Approval not found." } }, { status: 404 });
    return Response.json({ error: { code: "APPROVAL_CONFLICT", message: error instanceof Error ? error.message : "Approval is no longer pending." }, currentStatus: current.status }, { status: 409 });
  }
}
