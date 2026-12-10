import { db } from "@fuse/database";
import { getMemoryDreamSchedule, resolveDreamWindow, type MemoryDreamSchedule } from "@fuse/memory";

export const DREAM_RUN_STALE_MS = 30 * 60_000;
export const DREAM_QUEUE_DELAY_MS = 30_000;

export interface DreamSchedulerDeps {
  enqueue: (dreamRunId: string) => Promise<unknown>;
  now?: Date;
  schedule?: MemoryDreamSchedule;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

/**
 * Creates a scheduled run when enabled, due and no other run is active.
 * Concurrency is bounded to one run at a time; the unique active key makes a
 * duplicate tick from another worker harmless.
 */
export async function scheduleDueDreamRun(deps: DreamSchedulerDeps): Promise<{ created: boolean; reason: string; dreamRunId?: string }> {
  const schedule = deps.schedule ?? await getMemoryDreamSchedule();
  if (!schedule.enabled) return { created: false, reason: "disabled" };
  const now = deps.now ?? new Date();

  const active = await db.dreamRun.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } });
  if (active > 0) return { created: false, reason: "active-run" };

  const latest = await db.dreamRun.findFirst({
    where: { trigger: "SCHEDULED" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true }
  });
  if (latest && now.getTime() - latest.createdAt.getTime() < schedule.intervalHours * 3_600_000) {
    return { created: false, reason: "not-due" };
  }

  const { windowStart, windowEnd } = resolveDreamWindow(now, schedule.lookbackDays);
  let run;
  try {
    run = await db.dreamRun.create({
      data: { trigger: "SCHEDULED", status: "QUEUED", windowStart, windowEnd, activeKey: `scheduled:${now.toISOString()}` }
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { created: false, reason: "duplicate" };
    throw error;
  }
  await deps.enqueue(run.id);
  return { created: true, reason: "scheduled", dreamRunId: run.id };
}

/**
 * Worker-recovery reconciliation: runs abandoned by a stopped worker are marked
 * failed so they never stay active indefinitely, and queued runs whose job may
 * have been lost are re-sent (singleton keys make duplicates harmless).
 */
export async function reconcileDreamRuns(deps: DreamSchedulerDeps): Promise<{ failed: number; enqueued: number }> {
  const now = deps.now ?? new Date();
  const staleBefore = new Date(now.getTime() - DREAM_RUN_STALE_MS);
  const failed = await db.dreamRun.updateMany({
    where: {
      status: "RUNNING",
      OR: [{ startedAt: { lt: staleBefore } }, { startedAt: null, updatedAt: { lt: staleBefore } }]
    },
    data: {
      status: "FAILED",
      error: "The dream run stopped before it finished. Inspect its partial output and retry when ready.",
      completedAt: now,
      activeKey: null
    }
  });

  const schedule = deps.schedule ?? await getMemoryDreamSchedule();
  const queued = await db.dreamRun.findMany({
    where: { status: "QUEUED", createdAt: { lt: new Date(now.getTime() - DREAM_QUEUE_DELAY_MS) } },
    orderBy: { createdAt: "asc" },
    take: schedule.batchLimit,
    select: { id: true }
  });
  for (const run of queued) await deps.enqueue(run.id);
  return { failed: failed.count, enqueued: queued.length };
}
