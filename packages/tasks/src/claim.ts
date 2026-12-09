import { db, type Prisma, type Task } from "@fuse/database";
import { StaleClaimError } from "@fuse/agent";

export const STALE_TASK_MS = 30_000;

export interface ClaimedTask {
  task: Task;
  generation: number;
}

/**
 * Atomically claims a task for execution. A `PENDING` task, or a `RUNNING` task
 * whose heartbeat has gone stale, can be claimed. Every successful claim
 * increments `claimGeneration`, which fences every subsequent write.
 */
export async function claimTask(taskId: string, workerId: string, staleMs = STALE_TASK_MS): Promise<ClaimedTask | null> {
  const now = new Date();
  const claimed = await db.task.updateMany({
    where: {
      id: taskId,
      OR: [{ status: "PENDING" }, { status: "RUNNING", heartbeatAt: { lt: new Date(now.getTime() - staleMs) } }]
    },
    data: {
      status: "RUNNING",
      workerId,
      startedAt: now,
      heartbeatAt: now,
      pauseRequested: false,
      attempt: { increment: 1 },
      claimGeneration: { increment: 1 }
    }
  });
  if (claimed.count !== 1) return null;
  const task = await db.task.findUniqueOrThrow({ where: { id: taskId } });
  return { task, generation: task.claimGeneration };
}

export async function heartbeatTask(taskId: string, generation: number): Promise<void> {
  await db.task.updateMany({
    where: { id: taskId, claimGeneration: generation },
    data: { heartbeatAt: new Date() }
  });
}

/**
 * Runs `fn` inside a transaction that first proves the claim generation is
 * still current. A stale worker throws `StaleClaimError` and writes nothing.
 */
export async function withClaim<T>(taskId: string, generation: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    const fenced = await tx.task.updateMany({
      where: { id: taskId, claimGeneration: generation },
      data: { heartbeatAt: new Date() }
    });
    if (fenced.count !== 1) throw new StaleClaimError();
    return fn(tx);
  });
}
