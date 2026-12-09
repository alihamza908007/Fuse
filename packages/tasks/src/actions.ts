import { db } from "@fuse/database";
import { TaskActionSchema, TaskStatusSchema, type TaskAction } from "@fuse/contracts";
import { assertTaskAction, RESETTABLE_STEP_STATUSES } from "./state";
import { appendTaskLogInTransaction } from "./log";

export async function applyTaskAction(taskId: string, actionInput: TaskAction) {
  const action = TaskActionSchema.parse(actionInput);
  return db.$transaction(async (tx) => {
    const task = await tx.task.findUnique({ where: { id: taskId } });
    if (!task) throw new Error("Task not found.");
    const status = TaskStatusSchema.parse(task.status);
    assertTaskAction(status, action);

    let updated;
    if (action === "pause") {
      const data = status === "PENDING" ? { status: "PAUSED" as const } : { pauseRequested: true };
      const changed = await tx.task.updateMany({ where: { id: taskId, status }, data });
      if (changed.count !== 1) throw new Error("Task changed before the action could be applied.");
      updated = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    } else if (action === "resume") {
      const waitingApproval = await tx.taskStep.findFirst({ where: { taskId, status: "WAITING_APPROVAL" } });
      const changed = await tx.task.updateMany({
        where: { id: taskId, status: "PAUSED" },
        data: { status: waitingApproval ? "PAUSED" : "PENDING", pauseRequested: false }
      });
      if (changed.count !== 1) throw new Error("Task changed before the action could be applied.");
      updated = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    } else if (action === "cancel") {
      const changed = await tx.task.updateMany({
        where: { id: taskId, status },
        data: status === "RUNNING" ? { cancelRequested: true } : { status: "CANCELLED", cancelRequested: true, completedAt: new Date() }
      });
      if (changed.count !== 1) throw new Error("Task changed before the action could be applied.");
      if (status !== "RUNNING") {
        await tx.taskStep.updateMany({ where: { taskId, status: { in: ["PENDING", "WAITING_APPROVAL"] } }, data: { status: "SKIPPED", completedAt: new Date() } });
        await tx.approval.updateMany({ where: { taskId, status: "PENDING" }, data: { status: "EXPIRED", reason: "Task was cancelled.", decidedAt: new Date(), decidedBy: "system" } });
      }
      updated = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    } else {
      await tx.taskStep.updateMany({
        where: { taskId, status: { in: [...RESETTABLE_STEP_STATUSES] } },
        data: { status: "PENDING", error: null, startedAt: null, completedAt: null }
      });
      const changed = await tx.task.updateMany({
        where: { id: taskId, status },
        data: { status: "PENDING", pauseRequested: false, cancelRequested: false, error: null, result: null, workerId: null, heartbeatAt: null, completedAt: null }
      });
      if (changed.count !== 1) throw new Error("Task changed before the action could be applied.");
      updated = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    }

    await appendTaskLogInTransaction(tx, taskId, {
      level: "info",
      type: "task.action",
      message: `Task ${action} requested.`,
      data: { action, previousStatus: status, status: updated.status }
    });
    await tx.auditEvent.create({ data: { actor: "user", action: "task_action", targetType: "task", targetId: taskId, metadata: { action, status: updated.status } } });
    return updated;
  });
}
