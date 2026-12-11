import { db } from "@fuse/database";

const TERMINAL_TASK_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export interface SystemEventInput {
  sourceType: string;
  sourceId: string;
  kind: string;
  idempotencyKey?: string;
  result?: Record<string, unknown>;
}

/**
 * Creates a SystemEvent once. A supplied idempotencyKey makes repeated
 * emission safe across worker restarts and overlapping passes.
 */
export async function emitSystemEvent(input: SystemEventInput): Promise<void> {
  try {
    await db.systemEvent.create({
      data: {
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        kind: input.kind,
        idempotencyKey: input.idempotencyKey,
        result: (input.result ?? {}) as never
      }
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return;
    throw error;
  }
}

/** Emits a terminal task-status event (task_completed / task_failed / task_cancelled). */
export async function emitTaskStatusEvent(taskId: string, status: string): Promise<void> {
  if (!TERMINAL_TASK_STATUSES.has(status)) return;
  await emitSystemEvent({
    sourceType: "TASK",
    sourceId: taskId,
    kind: `task_${status.toLowerCase()}`,
    idempotencyKey: `task:${taskId}:${status}`
  });
}

/**
 * Re-emits missing terminal task events for recently updated tasks. This closes
 * crash windows between the status write and emission and covers paths that do
 * not go through the task handler (DLQ failure, cancellation, approval expiry).
 */
export async function reconcileTaskStatusEvents(now: Date = new Date()): Promise<number> {
  const tasks = await db.task.findMany({
    where: {
      status: { in: ["COMPLETED", "FAILED", "CANCELLED"] },
      updatedAt: { gte: new Date(now.getTime() - RECONCILE_WINDOW_MS) }
    },
    select: { id: true, status: true }
  });
  if (tasks.length === 0) return 0;
  const events = await db.systemEvent.findMany({
    where: { sourceType: "TASK", idempotencyKey: { not: null } },
    select: { idempotencyKey: true }
  });
  const keys = new Set(events.map((event) => event.idempotencyKey));
  let emitted = 0;
  for (const task of tasks) {
    const key = `task:${task.id}:${task.status}`;
    if (keys.has(key)) continue;
    await emitTaskStatusEvent(task.id, task.status);
    emitted += 1;
  }
  return emitted;
}
