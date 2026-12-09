import { TaskActionSchema } from "@fuse/contracts";
import { db } from "@fuse/database";
import { TaskTransitionError, applyTaskAction } from "@fuse/tasks";
import { enqueueTaskFromWeb } from "../../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const { id, action: rawAction } = await params;
  const action = TaskActionSchema.safeParse(rawAction);
  if (!action.success) return Response.json({ error: { code: "INVALID_ACTION", message: "Unsupported task action." } }, { status: 404 });

  try {
    const task = await applyTaskAction(id, action.data);
    if ((action.data === "resume" || action.data === "retry") && task.status === "PENDING") {
      try {
        await enqueueTaskFromWeb(task.id, task.priority);
      } catch {
        return Response.json({ error: { code: "QUEUE_UNAVAILABLE", message: "The task action was saved but could not be queued. The worker will retry it automatically." }, task }, { status: 503 });
      }
    }
    return Response.json({ task });
  } catch (error) {
    if (error instanceof TaskTransitionError) {
      const current = await db.task.findUnique({ where: { id }, select: { status: true } });
      return Response.json({ error: { code: error.code, message: error.message }, currentStatus: current?.status ?? null }, { status: 409 });
    }
    const current = await db.task.findUnique({ where: { id }, select: { id: true } }).catch(() => null);
    if (!current) return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });
    return Response.json({ error: { code: "TASK_ACTION_FAILED", message: error instanceof Error ? error.message : "Task action failed." } }, { status: 503 });
  }
}
