import type { TaskAction } from "@fuse/contracts";
import { TaskNotFoundError, TaskTransitionError, applyTaskAction } from "@fuse/tasks";
import { isSameOriginMutation } from "./local-origin";
import { enqueueTaskById } from "./tasks";

export async function runTaskAction(request: Request, taskId: string, action: TaskAction): Promise<Response> {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  try {
    const result = await applyTaskAction(taskId, action);
    if (result.shouldEnqueue) await enqueueTaskById(taskId).catch(() => undefined);
    return Response.json({ task: result.task });
  } catch (error) {
    if (error instanceof TaskTransitionError) {
      return Response.json(
        { error: { code: error.code, message: error.message, status: error.status } },
        { status: 409 }
      );
    }
    if (error instanceof TaskNotFoundError) {
      return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });
    }
    return Response.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
  }
}
