import { db } from "@fuse/database";
import { appendTaskLog } from "./log";
import { STALE_TASK_MS } from "./claim";

/**
 * Terminal failure from the dead-letter queue. Only a task that is still
 * `PENDING`/`RUNNING` with a stale heartbeat is failed: a fresh claim means a
 * live worker owns it, and the DLQ entry is for an older attempt.
 */
export async function failTaskFromDlq(taskId: string, message?: string): Promise<boolean> {
  const error = (message?.trim() || "The worker stopped before this task completed. Retry to continue.").slice(0, 1_000);
  const updated = await db.task.updateMany({
    where: {
      id: taskId,
      status: { in: ["PENDING", "RUNNING"] },
      OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(Date.now() - STALE_TASK_MS) } }]
    },
    data: { status: "FAILED", error, completedAt: new Date() }
  });
  if (updated.count !== 1) return false;
  await appendTaskLog(taskId, null, {
    level: "error",
    type: "task.dead_lettered",
    message: error
  });
  return true;
}
