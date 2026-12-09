import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import {
  decideApproval,
  expireApprovals,
  findValidApproval,
  requestArtifactApproval
} from "../../packages/tasks/src";

async function createPausedTaskWithStep() {
  return db.task.create({
    data: {
      instruction: "write a file",
      status: "PAUSED",
      steps: {
        create: [{ ordinal: 1, title: "write", instruction: "write pong.txt", status: "WAITING_APPROVAL" }]
      }
    },
    include: { steps: true }
  });
}

beforeEach(async () => {
  await db.task.deleteMany();
  await db.approval.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("artifact approvals", () => {
  it("approving resumes the paused task and sets a fresh grant window", async () => {
    const task = await createPausedTaskWithStep();
    const approval = await requestArtifactApproval({
      taskId: task.id,
      stepId: task.steps[0]!.id,
      requestedPaths: ["pong.txt"],
      ttlHours: 24
    });
    const decided = await decideApproval({ approvalId: approval.id, decision: "approve", ttlHours: 24 });
    expect(decided.status).toBe("APPROVED");
    expect(decided.expiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("PENDING");
    expect((await db.taskStep.findUniqueOrThrow({ where: { id: task.steps[0]!.id } })).status).toBe("PENDING");
    expect(await findValidApproval(task.id, "ARTIFACT_WRITE")).not.toBeNull();
  });

  it("rejecting fails the task and its step", async () => {
    const task = await createPausedTaskWithStep();
    const approval = await requestArtifactApproval({
      taskId: task.id,
      stepId: task.steps[0]!.id,
      requestedPaths: ["pong.txt"],
      ttlHours: 24
    });
    await decideApproval({ approvalId: approval.id, decision: "reject", ttlHours: 24 });
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("FAILED");
    expect((await db.taskStep.findUniqueOrThrow({ where: { id: task.steps[0]!.id } })).status).toBe("FAILED");
  });

  it("expiring a pending approval fails the paused task", async () => {
    const task = await createPausedTaskWithStep();
    const approval = await requestArtifactApproval({ taskId: task.id, requestedPaths: ["pong.txt"], ttlHours: 24 });
    await db.approval.update({ where: { id: approval.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const result = await expireApprovals();
    expect(result.expiredPending).toBe(1);
    expect((await db.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe("EXPIRED");
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("FAILED");
  });

  it("a retry after an expired grant creates a new approval linked to the old one", async () => {
    const task = await createPausedTaskWithStep();
    const granted = await db.approval.create({
      data: {
        kind: "ARTIFACT_WRITE",
        status: "APPROVED",
        taskId: task.id,
        payload: { scope: "task-workspace", directory: task.id, requestedPaths: ["pong.txt"] },
        expiresAt: new Date(Date.now() - 1000)
      }
    });
    const renewed = await requestArtifactApproval({ taskId: task.id, requestedPaths: ["pong.txt"], ttlHours: 24 });
    expect(renewed.status).toBe("PENDING");
    expect(renewed.renewedFromId).toBe(granted.id);
    expect(await findValidApproval(task.id, "ARTIFACT_WRITE")).toBeNull();
  });

  it("reuses an existing pending approval instead of creating a duplicate", async () => {
    const task = await createPausedTaskWithStep();
    const first = await requestArtifactApproval({ taskId: task.id, requestedPaths: ["a.txt"], ttlHours: 24 });
    const second = await requestArtifactApproval({ taskId: task.id, requestedPaths: ["b.txt"], ttlHours: 24 });
    expect(second.id).toBe(first.id);
  });
});
