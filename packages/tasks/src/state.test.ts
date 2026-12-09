import { describe, expect, it } from "vitest";
import { assertTaskAction, canTaskAction, RESETTABLE_STEP_STATUSES, TaskTransitionError } from "./state";

describe("task state machine", () => {
  it.each([
    ["PENDING", "pause", true],
    ["PENDING", "cancel", true],
    ["PENDING", "resume", false],
    ["RUNNING", "pause", true],
    ["RUNNING", "cancel", true],
    ["RUNNING", "retry", false],
    ["PAUSED", "resume", true],
    ["PAUSED", "cancel", true],
    ["PAUSED", "retry", false],
    ["COMPLETED", "retry", false],
    ["FAILED", "retry", true],
    ["CANCELLED", "retry", true]
  ] as const)("canTaskAction(%s, %s) === %s", (status, action, expected) => {
    expect(canTaskAction(status, action)).toBe(expected);
  });

  it("throws a transition error for an invalid action", () => {
    expect(() => assertTaskAction("COMPLETED", "retry")).toThrow(TaskTransitionError);
    try {
      assertTaskAction("COMPLETED", "pause");
    } catch (error) {
      expect((error as TaskTransitionError).code).toBe("INVALID_TASK_TRANSITION");
      expect((error as Error).message).toContain("COMPLETED");
    }
  });

  it("lists the resettable step statuses", () => {
    expect(RESETTABLE_STEP_STATUSES).toEqual(["FAILED", "RUNNING", "WAITING_APPROVAL", "SKIPPED"]);
  });
});
