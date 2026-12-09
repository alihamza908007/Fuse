import { db, type Task } from "@fuse/database";
import type { TaskAction } from "@fuse/contracts";
import { assertTaskAction, RESETTABLE_STEP_STATUSES } from "./state";
import { appendTaskLog } from "./log";

export class TaskNotFoundError extends Error {
  readonly code = "TASK_NOT_FOUND";

  constructor(readonly taskId: string) {
    super(`Task ${taskId} was not found.`);
    this.name = "TaskNotFoundError";
  }
}

export interface TaskActionResult {
  task: Task;
  shouldEnqueue: boolean;
}

export async function applyTaskAction(taskId: string, action: TaskAction): Promise<TaskActionResult> {
  const task = await db.task.findUnique({ where: { id: taskId }, include: { steps: { select: { id: true, status: true } } } });
  if (!task) throw new TaskNotFoundError(taskId);
  assertTaskAction(task.status, action);

  let shouldEnqueue = false;

  switch (action) {
    case "pause": {
      await db.task.update({
        where: { id: taskId },
        data: { pauseRequested: true, ...(task.status === "PENDING" ? { status: "PAUSED" as const } : {}) }
      });
      break;
    }
    case "resume": {
      const waiting = task.steps.some((step) => step.status === "WAITING_APPROVAL");
      await db.task.update({
        where: { id: taskId },
        data: { pauseRequested: false, ...(waiting ? {} : { status: "PENDING" as const }) }
      });
      shouldEnqueue = !waiting;
      break;
    }
    case "cancel": {
      if (task.status === "RUNNING") {
        await db.task.update({ where: { id: taskId }, data: { cancelRequested: true } });
      } else {
        await db.$transaction([
          db.task.update({ where: { id: taskId }, data: { status: "CANCELLED", cancelRequested: true } }),
          db.taskStep.updateMany({
            where: { taskId, status: { in: ["PENDING", "RUNNING", "WAITING_APPROVAL", "FAILED"] } },
            data: { status: "SKIPPED" }
          })
        ]);
      }
      break;
    }
    case "retry": {
      await db.$transaction([
        db.taskStep.updateMany({
          where: { taskId, status: { in: [...RESETTABLE_STEP_STATUSES] } },
          data: { status: "PENDING", error: null, startedAt: null, completedAt: null }
        }),
        db.task.update({
          where: { id: taskId },
          data: {
            status: "PENDING",
            error: null,
            result: null,
            workerId: null,
            heartbeatAt: null,
            completedAt: null,
            pauseRequested: false,
            cancelRequested: false
          }
        })
      ]);
      shouldEnqueue = true;
      break;
    }
  }

  const updated = await db.task.findUniqueOrThrow({ where: { id: taskId } });
  await appendTaskLog(taskId, null, {
    level: "info",
    type: `task.${action}`,
    message: `Task ${action} requested.`,
    data: { action, status: updated.status }
  });
  return { task: updated, shouldEnqueue };
}
