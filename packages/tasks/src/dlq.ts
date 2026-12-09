import { db } from "@fuse/database";
import { appendTaskLogInTransaction } from "./log";
import { writeTaskCheckpointInTransaction } from "./checkpoint";

export async function failTaskFromDlq(taskId: string, message = "Task failed after queue retries were exhausted.", staleMs = 30_000): Promise<boolean> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - staleMs);
  return db.$transaction(async (tx) => {
    const changed = await tx.task.updateMany({
      where: {
        id: taskId,
        status: { in: ["PENDING", "RUNNING"] },
        OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: staleBefore } }]
      },
      data: { status: "FAILED", error: message.slice(0, 500), completedAt: now, workerId: null, heartbeatAt: null }
    });
    if (changed.count !== 1) return false;
    await appendTaskLogInTransaction(tx, taskId, { level: "error", type: "task.failed", message: message.slice(0, 500), data: { source: "dead-letter" } });
    await writeTaskCheckpointInTransaction(tx, taskId, null, { reason: "dead-letter", error: message.slice(0, 500) });
    await tx.auditEvent.create({ data: { actor: "worker", action: "task_failed_dlq", targetType: "task", targetId: taskId, metadata: { error: message.slice(0, 500) } } });
    return true;
  });
}
