import type { Job } from "pg-boss";
import { db } from "@fuse/database";
import { MemoryDreamJobSchema, type MemoryDreamJobData } from "@fuse/queue";
import { runMemoryDream, type MemoryDreamDependencies } from "@fuse/memory";

const RETRY_STALE_RUN_MS = 30 * 60_000;

export interface DreamHandlerDeps {
  memoryRoot: string;
  dependencies?: Partial<MemoryDreamDependencies>;
}

/**
 * Processes one `memory-dream` job. A run that already completed is a no-op so
 * duplicate delivery is harmless. A failed run is reset for a queue retry, and
 * a run abandoned by a stopped worker is re-claimed once stale. All canonical
 * writes still require user approval through the existing proposal flow.
 */
export async function handleMemoryDream(job: Job<MemoryDreamJobData>, deps: DreamHandlerDeps): Promise<void> {
  const { dreamRunId } = MemoryDreamJobSchema.parse(job.data);
  if (job.signal.aborted) return;
  const run = await db.dreamRun.findUnique({
    where: { id: dreamRunId },
    select: { id: true, status: true, startedAt: true, windowStart: true, windowEnd: true }
  });
  if (!run || run.status === "COMPLETED" || run.status === "CANCELLED") return;

  if (run.status === "FAILED") {
    const reset = await db.dreamRun.updateMany({
      where: { id: dreamRunId, status: "FAILED" },
      data: { status: "QUEUED", error: null, completedAt: null, activeKey: null }
    });
    if (!reset.count) return;
  } else if (run.status === "RUNNING") {
    const staleBefore = new Date(Date.now() - RETRY_STALE_RUN_MS);
    if (!run.startedAt || run.startedAt >= staleBefore) return;
    const reset = await db.dreamRun.updateMany({
      where: { id: dreamRunId, status: "RUNNING", startedAt: run.startedAt },
      data: { status: "QUEUED", error: null, completedAt: null }
    });
    if (!reset.count) return;
  }

  const claimed = await db.dreamRun.updateMany({
    where: { id: dreamRunId, status: "QUEUED" },
    data: { status: "RUNNING", startedAt: new Date(), completedAt: null, error: null }
  });
  if (!claimed.count) return;

  await runMemoryDream(
    { dreamRunId, root: deps.memoryRoot, windowStart: run.windowStart, windowEnd: run.windowEnd },
    { ...deps.dependencies, signal: job.signal, claimRun: async () => true }
  );
}

/** Marks a run failed when its job exhausts retries and reaches the DLQ. */
export async function failMemoryDreamFromDlq(dreamRunId: string, message?: string): Promise<void> {
  await db.dreamRun.updateMany({
    where: { id: dreamRunId, status: { in: ["QUEUED", "RUNNING"] } },
    data: {
      status: "FAILED",
      error: (message ?? "The memory dream job failed after its retries were exhausted.").slice(0, 2_000),
      completedAt: new Date(),
      activeKey: null
    }
  });
}
