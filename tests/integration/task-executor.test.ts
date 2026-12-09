import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { AgentToolInterrupt, type AgentTurnResult } from "../../packages/agent/src";
import type { OllamaClient } from "../../packages/ollama/src";
import { claimTask, executeTask } from "../../packages/tasks/src";

let workspaceRoot: string;

function turn(content = "ok"): AgentTurnResult {
  return { content, promptTokens: 1, completionTokens: 1, citations: [], toolCalls: 0, toolResults: [] };
}

function baseInput(taskId: string, generation: number, overrides: Record<string, unknown> = {}) {
  return {
    taskId,
    generation,
    workspaceRoot,
    retentionDays: 30,
    approvalTtlHours: 24,
    modelName: "fake-model",
    client: {} as OllamaClient,
    linkedHistory: [],
    ...overrides
  };
}

/** Claims a freshly created task and returns the generation. */
async function claim(taskId: string): Promise<number> {
  const claimed = await claimTask(taskId, "worker-a");
  if (!claimed) throw new Error("claim failed");
  return claimed.generation;
}

beforeEach(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-executor-"));
  await db.task.deleteMany();
  await db.approval.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("executeTask", () => {
  it("plans, runs every step and completes", async () => {
    const task = await db.task.create({ data: { instruction: "do two things" } });
    const generation = await claim(task.id);
    const runTurn = vi.fn().mockResolvedValue(turn("ok"));
    const outcome = await executeTask(
      baseInput(task.id, generation, {
        runTurn,
        plan: [
          { title: "one", instruction: "do one" },
          { title: "two", instruction: "do two" }
        ]
      })
    );
    expect(outcome).toBe("COMPLETED");
    expect(runTurn).toHaveBeenCalledTimes(2);
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("COMPLETED");
    expect((await db.taskStep.findMany({ where: { taskId: task.id } })).map((step) => step.status)).toEqual([
      "COMPLETED",
      "COMPLETED"
    ]);
  });

  it("skips completed steps on resume", async () => {
    const task = await db.task.create({
      data: {
        instruction: "resume",
        plan: { goal: "g", steps: [{ title: "one" }, { title: "two" }] },
        steps: {
          create: [
            { ordinal: 1, title: "one", instruction: "do one", status: "COMPLETED", output: "first done" },
            { ordinal: 2, title: "two", instruction: "do two", status: "PENDING" }
          ]
        }
      }
    });
    const generation = await claim(task.id);
    const runTurn = vi.fn().mockResolvedValue(turn("second"));
    const outcome = await executeTask(baseInput(task.id, generation, { runTurn }));
    expect(outcome).toBe("COMPLETED");
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id, ordinal: 1 } })).output).toBe("first done");
  });

  it("pauses on AgentToolInterrupt", async () => {
    const task = await db.task.create({
      data: {
        instruction: "write",
        plan: { goal: "g", steps: [{ title: "one" }] },
        steps: { create: [{ ordinal: 1, title: "one", instruction: "write it", status: "PENDING" }] }
      }
    });
    const generation = await claim(task.id);
    const runTurn = vi.fn().mockRejectedValue(new AgentToolInterrupt("apr-1", "approval required"));
    const outcome = await executeTask(baseInput(task.id, generation, { runTurn }));
    expect(outcome).toBe("PAUSED");
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("PAUSED");
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id, ordinal: 1 } })).status).toBe("WAITING_APPROVAL");
  });

  it("resets to PENDING and fails the step on a normal error", async () => {
    const task = await db.task.create({
      data: {
        instruction: "fail",
        plan: { goal: "g", steps: [{ title: "one" }] },
        steps: { create: [{ ordinal: 1, title: "one", instruction: "fail it", status: "PENDING" }] }
      }
    });
    const generation = await claim(task.id);
    const runTurn = vi.fn().mockRejectedValue(new Error("provider down"));
    await expect(executeTask(baseInput(task.id, generation, { runTurn }))).rejects.toThrow("provider down");
    const updated = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(updated.status).toBe("PENDING");
    expect(updated.error).toContain("provider down");
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id, ordinal: 1 } })).status).toBe("FAILED");
  });

  it("fails a step when the last write_artifact tool failed", async () => {
    const task = await db.task.create({
      data: {
        instruction: "artifact",
        plan: { goal: "g", steps: [{ title: "one" }] },
        steps: { create: [{ ordinal: 1, title: "one", instruction: "write it", status: "PENDING" }] }
      }
    });
    const generation = await claim(task.id);
    const runTurn = vi.fn().mockResolvedValue({
      ...turn("prose only"),
      toolCalls: 1,
      toolResults: [{ name: "write_artifact", status: "failed", summary: "Artifact write failed." }]
    });
    await expect(executeTask(baseInput(task.id, generation, { runTurn }))).rejects.toThrow(/artifact write failed/i);
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id, ordinal: 1 } })).status).toBe("FAILED");
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("PENDING");
  });

  it("writes nothing when jobSignal aborted", async () => {
    const task = await db.task.create({
      data: {
        instruction: "abort",
        plan: { goal: "g", steps: [{ title: "one" }] },
        steps: { create: [{ ordinal: 1, title: "one", instruction: "do it", status: "PENDING" }] }
      }
    });
    const generation = await claim(task.id);
    const before = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    const controller = new AbortController();
    controller.abort();
    const runTurn = vi.fn();
    const outcome = await executeTask(baseInput(task.id, generation, { runTurn, jobSignal: controller.signal }));
    expect(outcome).toBe("RUNNING");
    expect(runTurn).not.toHaveBeenCalled();
    const after = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.status).toBe(before.status);
    expect(after.logSequence).toBe(before.logSequence);
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe("PENDING");
  });

  it("returns CANCELLED on cancelSignal", async () => {
    const task = await db.task.create({
      data: {
        instruction: "cancel",
        plan: { goal: "g", steps: [{ title: "one" }] },
        steps: { create: [{ ordinal: 1, title: "one", instruction: "do it", status: "PENDING" }] }
      }
    });
    const generation = await claim(task.id);
    const controller = new AbortController();
    const runTurn = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    const outcome = await executeTask(baseInput(task.id, generation, { runTurn, cancelSignal: controller.signal }));
    expect(outcome).toBe("CANCELLED");
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("CANCELLED");
  });
});
