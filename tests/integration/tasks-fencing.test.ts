import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { StaleClaimError } from "../../packages/agent/src";
import {
  appendTaskLog,
  applyTaskAction,
  claimTask,
  TaskTransitionError,
  writeTaskCheckpoint,
  withClaim
} from "../../packages/tasks/src";

async function createTask(status: "PENDING" | "FAILED" | "CANCELLED" = "PENDING", steps: Array<"PENDING" | "COMPLETED" | "SKIPPED" | "FAILED"> = []) {
  return db.task.create({
    data: {
      instruction: "do the thing",
      status,
      steps: {
        create: steps.map((stepStatus, index) => ({
          ordinal: index + 1,
          title: `step ${index + 1}`,
          instruction: `do ${index + 1}`,
          status: stepStatus
        }))
      }
    }
  });
}

beforeEach(async () => {
  await db.task.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("task claim fencing", () => {
  it("claims a pending task and increments the generation", async () => {
    const task = await createTask();
    const claimed = await claimTask(task.id, "worker-a");
    expect(claimed?.generation).toBe(1);
    expect(claimed?.task.status).toBe("RUNNING");
  });

  it("rejects a fresh RUNNING task and allows a stale one", async () => {
    const task = await createTask();
    await claimTask(task.id, "worker-a");
    expect(await claimTask(task.id, "worker-b")).toBeNull();
    await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
    expect((await claimTask(task.id, "worker-b", 30_000))?.generation).toBe(2);
  });

  it("stale generation cannot write a log or checkpoint", async () => {
    const task = await createTask();
    const first = await claimTask(task.id, "worker-a");
    await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
    await claimTask(task.id, "worker-b", 30_000);
    await expect(appendTaskLog(task.id, first!.generation, { level: "info", type: "x", message: "x" })).rejects.toBeInstanceOf(
      StaleClaimError
    );
    await expect(writeTaskCheckpoint(task.id, first!.generation, null, {})).rejects.toBeInstanceOf(StaleClaimError);
    await expect(withClaim(task.id, first!.generation, async () => undefined)).rejects.toBeInstanceOf(StaleClaimError);
    expect(await db.taskLog.count({ where: { taskId: task.id } })).toBe(0);
    expect(await db.taskCheckpoint.count({ where: { taskId: task.id } })).toBe(0);
  });

  it("allocates unique log and checkpoint sequences", async () => {
    const task = await createTask();
    const claimed = await claimTask(task.id, "worker-a");
    await appendTaskLog(task.id, claimed!.generation, { level: "info", type: "a", message: "a" });
    await appendTaskLog(task.id, claimed!.generation, { level: "info", type: "b", message: "b" });
    await writeTaskCheckpoint(task.id, claimed!.generation, null, { step: 1 });
    await writeTaskCheckpoint(task.id, claimed!.generation, null, { step: 2 });
    const logs = await db.taskLog.findMany({ where: { taskId: task.id }, orderBy: { sequence: "asc" } });
    const checkpoints = await db.taskCheckpoint.findMany({ where: { taskId: task.id }, orderBy: { sequence: "asc" } });
    expect(logs.map((log) => log.sequence)).toEqual([1, 2]);
    expect(checkpoints.map((checkpoint) => checkpoint.sequence)).toEqual([1, 2]);
  });
});

describe("task actions", () => {
  it("pauses a pending task", async () => {
    const task = await createTask();
    const result = await applyTaskAction(task.id, "pause");
    expect(result.task.status).toBe("PAUSED");
    expect(result.shouldEnqueue).toBe(false);
  });

  it("resumes a paused task and clears flags", async () => {
    const task = await createTask("PENDING");
    await applyTaskAction(task.id, "pause");
    const result = await applyTaskAction(task.id, "resume");
    expect(result.task.status).toBe("PENDING");
    expect(result.task.pauseRequested).toBe(false);
    expect(result.shouldEnqueue).toBe(true);
  });

  it("cancels a running task by setting the cancel flag", async () => {
    const task = await createTask();
    await claimTask(task.id, "worker-a");
    const result = await applyTaskAction(task.id, "cancel");
    expect(result.task.status).toBe("RUNNING");
    expect(result.task.cancelRequested).toBe(true);
  });

  it("skips pending steps when cancelling a paused task", async () => {
    const task = await createTask("PENDING", ["PENDING", "COMPLETED"]);
    await applyTaskAction(task.id, "pause");
    const result = await applyTaskAction(task.id, "cancel");
    expect(result.task.status).toBe("CANCELLED");
    const steps = await db.taskStep.findMany({ where: { taskId: task.id }, orderBy: { ordinal: "asc" } });
    expect(steps.map((step) => step.status)).toEqual(["SKIPPED", "COMPLETED"]);
  });

  it("retry resets failed and skipped steps but keeps completed steps", async () => {
    const task = await createTask("FAILED", ["COMPLETED", "FAILED", "SKIPPED"]);
    const result = await applyTaskAction(task.id, "retry");
    expect(result.task.status).toBe("PENDING");
    expect(result.shouldEnqueue).toBe(true);
    const steps = await db.taskStep.findMany({ where: { taskId: task.id }, orderBy: { ordinal: "asc" } });
    expect(steps.map((step) => step.status)).toEqual(["COMPLETED", "PENDING", "PENDING"]);
  });

  it("rejects an invalid transition", async () => {
    const task = await createTask("PENDING");
    await expect(applyTaskAction(task.id, "retry")).rejects.toBeInstanceOf(TaskTransitionError);
  });
});
