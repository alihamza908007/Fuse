import { db } from "@fuse/database";

const TERMINAL_TASK_STATUSES = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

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
