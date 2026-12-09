import type { TaskAction, TaskStatus } from "@fuse/contracts";

export const RESETTABLE_STEP_STATUSES = ["FAILED", "RUNNING", "WAITING_APPROVAL", "SKIPPED"] as const;

const ALLOWED_ACTIONS: Record<TaskStatus, readonly TaskAction[]> = {
  PENDING: ["pause", "cancel"],
  RUNNING: ["pause", "cancel"],
  PAUSED: ["resume", "cancel"],
  COMPLETED: [],
  FAILED: ["retry"],
  CANCELLED: ["retry"]
};

export class TaskTransitionError extends Error {
  readonly code = "INVALID_TASK_TRANSITION";

  constructor(
    readonly status: TaskStatus,
    readonly action: TaskAction
  ) {
    super(`Cannot ${action} a task that is ${status}.`);
    this.name = "TaskTransitionError";
  }
}

export function canTaskAction(status: TaskStatus, action: TaskAction): boolean {
  return ALLOWED_ACTIONS[status]?.includes(action) ?? false;
}

export function assertTaskAction(status: TaskStatus, action: TaskAction): void {
  if (!canTaskAction(status, action)) throw new TaskTransitionError(status, action);
}
