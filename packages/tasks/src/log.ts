import { db, type Prisma } from "@fuse/database";
import { withClaim } from "./claim";

export interface TaskLogEntry {
  level: "info" | "warn" | "error";
  type: string;
  message: string;
  stepId?: string | null;
  data?: Prisma.InputJsonValue;
}

export type { TaskLog } from "@fuse/database";

export async function appendTaskLogInTransaction(
  tx: Prisma.TransactionClient,
  taskId: string,
  entry: TaskLogEntry
): Promise<void> {
  const updated = await tx.task.update({
    where: { id: taskId },
    data: { logSequence: { increment: 1 } },
    select: { logSequence: true }
  });
  await tx.taskLog.create({
    data: {
      taskId,
      sequence: updated.logSequence,
      stepId: entry.stepId ?? null,
      level: entry.level,
      type: entry.type,
      message: entry.message,
      data: entry.data
    }
  });
}

/**
 * Appends a task log with a monotonic sequence. When `generation` is provided
 * the write is fenced: a stale worker cannot append. Pass `null` for
 * user/API-driven actions that do not hold a claim.
 */
export async function appendTaskLog(taskId: string, generation: number | null, entry: TaskLogEntry): Promise<void> {
  if (generation === null) {
    await db.$transaction((tx) => appendTaskLogInTransaction(tx, taskId, entry));
    return;
  }
  await withClaim(taskId, generation, (tx) => appendTaskLogInTransaction(tx, taskId, entry));
}
