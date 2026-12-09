import type { TaskAction, TaskStatus, TaskStepStatus } from "@fuse/contracts";

export const RESETTABLE_STEP_STATUSES = ["FAILED", "RUNNING", "WAITING_APPROVAL", "SKIPPED"] as const satisfies readonly TaskStepStatus[];

const TASK_ACTIONS: Record<TaskStatus, readonly TaskAction[]> = {
  PENDING: ["pause", "cancel"],
  RUNNING: ["pause", "cancel"],
  PAUSED: ["resume", "cancel"],
  COMPLETED: [],
  FAILED: ["retry"],
  CANCELLED: ["retry"]
};

export class TaskTransitionError extends Error {
  readonly code = "INVALID_TASK_TRANSITION";

  constructor(status: TaskStatus, action: TaskAction) {
    super(`Cannot ${action} a task while it is ${status}.`);
    this.name = "TaskTransitionError";
  }
}

export function canTaskAction(status: TaskStatus, action: TaskAction): boolean {
  return TASK_ACTIONS[status].includes(action);
}

export function assertTaskAction(status: TaskStatus, action: TaskAction): void {
  if (!canTaskAction(status, action)) throw new TaskTransitionError(status, action);
}
