import type { PgBoss } from "pg-boss";
import { db } from "@fuse/database";
import { enqueueAgentRun, enqueueTask } from "@fuse/queue";
import { expireApprovals } from "@fuse/tasks";
import { createLogger } from "@fuse/observability";

const logger = createLogger("worker");

const RECONCILE_AFTER_MS = 30_000;
const RECONCILE_BATCH = 100;

/**
 * Re-sends rows that are ready but whose queue job may be missing (for example
 * a `send` that failed after the transaction committed). `singletonKey` and
 * the DB claim make duplicate sends harmless.
 */
export async function reconcileQueuedWork(boss: PgBoss): Promise<{ tasks: number; runs: number }> {
  const cutoff = new Date(Date.now() - RECONCILE_AFTER_MS);
  const tasks = await db.task.findMany({
    where: { status: "PENDING", createdAt: { lt: cutoff } },
    orderBy: { createdAt: "asc" },
    take: RECONCILE_BATCH,
    select: { id: true, priority: true }
  });
  for (const task of tasks) {
    await enqueueTask(boss, task.id, task.priority).catch((error: unknown) =>
      logger.warn("Task reconciliation send failed", {
        taskId: task.id,
        message: error instanceof Error ? error.message : "unknown"
      })
    );
  }

  const runs = await db.agentRun.findMany({
    where: { status: "QUEUED", availableAt: { lt: cutoff } },
    orderBy: { createdAt: "asc" },
    take: RECONCILE_BATCH,
    select: { id: true }
  });
  for (const run of runs) {
    await enqueueAgentRun(boss, run.id).catch((error: unknown) =>
      logger.warn("Agent run reconciliation send failed", {
        runId: run.id,
        message: error instanceof Error ? error.message : "unknown"
      })
    );
  }

  if (tasks.length || runs.length) logger.info("Reconciled queued work", { tasks: tasks.length, runs: runs.length });
  return { tasks: tasks.length, runs: runs.length };
}

/** Periodic maintenance: expire stale approvals and fail their paused tasks. */
export async function runMaintenance(): Promise<void> {
  const result = await expireApprovals();
  if (result.expiredPending || result.expiredApproved) {
    logger.info("Expired approvals", { ...result });
  }
}
