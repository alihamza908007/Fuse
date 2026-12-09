import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { AgentToolInterrupt } from "../../packages/agent/src";
import { claimTask, createWriteArtifactTool } from "../../packages/tasks/src";

let workspaceRoot: string;

async function createTaskWithApproval(approval: "none" | "valid" | "expired" = "none") {
  const task = await db.task.create({
    data: {
      instruction: "write pong",
      steps: { create: [{ ordinal: 1, title: "write", instruction: "write pong", status: "WAITING_APPROVAL" }] }
    },
    include: { steps: true }
  });
  const claimed = await claimTask(task.id, "worker-a");
  if (approval !== "none") {
    await db.approval.create({
      data: {
        kind: "ARTIFACT_WRITE",
        status: "APPROVED",
        taskId: task.id,
        stepId: task.steps[0]!.id,
        payload: { scope: "task-workspace", directory: task.id, requestedPaths: ["pong.txt"] },
        expiresAt: approval === "valid" ? new Date(Date.now() + 3_600_000) : new Date(Date.now() - 3_600_000)
      }
    });
  }
  return { task, step: task.steps[0]!, generation: claimed!.generation };
}

beforeEach(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-task-workspace-"));
  await db.task.deleteMany();
  await db.approval.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("write_artifact tool", () => {
  it("interrupts and requests approval when no valid grant exists", async () => {
    const { task, step, generation } = await createTaskWithApproval("none");
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    await expect(tool.handler({ path: "pong.txt", content: "pong" }, {} as never)).rejects.toBeInstanceOf(AgentToolInterrupt);
    const pending = await db.approval.findMany({ where: { taskId: task.id, status: "PENDING" } });
    expect(pending).toHaveLength(1);
    expect(await db.artifact.count({ where: { taskId: task.id } })).toBe(0);
  });

  it("writes, checksums and records with a valid grant", async () => {
    const { task, step, generation } = await createTaskWithApproval("valid");
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    const output = (await tool.handler({ path: "pong.txt", content: "pong" }, {} as never)) as { value: { sha256: string } };
    expect(output.value.sha256).toBe(createHash("sha256").update("pong").digest("hex"));
    const artifact = await db.artifact.findUnique({ where: { taskId_relativePath: { taskId: task.id, relativePath: "pong.txt" } } });
    expect(artifact).not.toBeNull();
    expect(artifact!.sha256).toBe(output.value.sha256);
    expect(await fs.readFile(path.join(workspaceRoot, task.id, "pong.txt"), "utf8")).toBe("pong");
    expect(await db.toolExecution.count({ where: { taskId: task.id, toolName: "write_artifact" } })).toBe(1);
  });

  it("is idempotent when the same content is written twice", async () => {
    const { task, step, generation } = await createTaskWithApproval("valid");
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    await tool.handler({ path: "pong.txt", content: "pong" }, {} as never);
    await tool.handler({ path: "pong.txt", content: "pong" }, {} as never);
    expect(await db.artifact.count({ where: { taskId: task.id } })).toBe(1);
    expect(await db.toolExecution.count({ where: { taskId: task.id } })).toBe(1);
  });

  it("does not reuse an expired grant", async () => {
    const { task, step, generation } = await createTaskWithApproval("expired");
    const expired = await db.approval.findFirstOrThrow({ where: { taskId: task.id } });
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    await expect(tool.handler({ path: "pong.txt", content: "pong" }, {} as never)).rejects.toBeInstanceOf(AgentToolInterrupt);
    const pending = await db.approval.findFirstOrThrow({ where: { taskId: task.id, status: "PENDING" } });
    expect(pending.renewedFromId).toBe(expired.id);
    expect(await db.artifact.count({ where: { taskId: task.id } })).toBe(0);
  });

  it("records nothing when the claim is stale", async () => {
    const { task, step, generation } = await createTaskWithApproval("valid");
    await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
    await claimTask(task.id, "worker-b", 30_000);
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    await expect(tool.handler({ path: "pong.txt", content: "pong" }, {} as never)).rejects.toThrow();
    expect(await db.artifact.count({ where: { taskId: task.id } })).toBe(0);
    expect(await db.toolExecution.count({ where: { taskId: task.id } })).toBe(0);
    expect(await db.taskLog.count({ where: { taskId: task.id, type: "artifact.written" } })).toBe(0);
    await expect(fs.stat(path.join(workspaceRoot, task.id, "pong.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not request approval when the claim is stale", async () => {
    const { task, step, generation } = await createTaskWithApproval("none");
    await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
    await claimTask(task.id, "worker-b", 30_000);
    const tool = createWriteArtifactTool({ taskId: task.id, stepId: step.id, generation, workspaceRoot, retentionDays: 30, approvalTtlHours: 24 });
    await expect(tool.handler({ path: "pong.txt", content: "pong" }, {} as never)).rejects.toThrow();
    expect(await db.approval.count({ where: { taskId: task.id } })).toBe(0);
    expect(await db.taskLog.count({ where: { taskId: task.id, type: "approval.requested" } })).toBe(0);
    await expect(fs.stat(path.join(workspaceRoot, task.id, "pong.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
