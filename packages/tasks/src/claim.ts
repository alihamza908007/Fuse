import { db, type Prisma } from "@fuse/database";
import { StaleClaimError } from "@fuse/agent";

export const STALE_TASK_MS = 30_000;

export async function claimTask(taskId: string, workerId: string, staleMs = STALE_TASK_MS) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - staleMs);
  return db.$transaction(async (tx) => {
    const result = await tx.task.updateMany({
      where: {
        id: taskId,
        OR: [
          { status: "PENDING" },
          { status: "RUNNING", heartbeatAt: { lt: staleBefore } }
        ]
      },
      data: {
        status: "RUNNING",
        workerId,
        startedAt: now,
        heartbeatAt: now,
        attempt: { increment: 1 },
        claimGeneration: { increment: 1 }
      }
    });
    if (result.count !== 1) return null;
    const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    const log = await tx.task.update({ where: { id: taskId }, data: { logSequence: { increment: 1 } }, select: { logSequence: true } });
    await tx.taskLog.create({ data: { taskId, sequence: log.logSequence, level: "info", type: "task.started", message: `Task attempt ${task.attempt} started.`, data: { workerId, attempt: task.attempt, claimGeneration: task.claimGeneration } } });
    return { task, generation: task.claimGeneration };
  });
}

export async function withClaim<T>(taskId: string, generation: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    const fenced = await tx.task.updateMany({
      where: { id: taskId, claimGeneration: generation, status: "RUNNING" },
      data: { heartbeatAt: new Date() }
    });
    if (fenced.count !== 1) throw new StaleClaimError();
    return fn(tx);
  });
}

export async function heartbeatTask(taskId: string, generation: number): Promise<void> {
  const result = await db.task.updateMany({
    where: { id: taskId, claimGeneration: generation, status: "RUNNING" },
    data: { heartbeatAt: new Date() }
  });
  if (result.count !== 1) throw new StaleClaimError();
}
