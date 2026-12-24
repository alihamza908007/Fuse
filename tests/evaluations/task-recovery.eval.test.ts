import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { StaleClaimError, type AgentTurnResult } from "../../packages/agent/src";
import { claimTask, executeTask, withClaim } from "../../packages/tasks/src";
import type { OllamaClient } from "../../packages/ollama/src";

const createdTaskIds: string[] = [];
const tempDirs: string[] = [];

function turn(content: string): AgentTurnResult {
  return { content, promptTokens: 1, completionTokens: 1, citations: [], toolCalls: 0, toolResults: [] };
}

describe("task recovery evaluation", () => {
  beforeEach(() => {
    createdTaskIds.length = 0;
    tempDirs.length = 0;
  });

  afterEach(async () => {
    if (createdTaskIds.length > 0) {
      await db.task.deleteMany({ where: { id: { in: createdTaskIds } } });
      createdTaskIds.length = 0;
    }
    for (const directory of tempDirs) {
      await fs.rm(directory, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("takes over a stale claim, skips completed steps, and fences stale writes", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-task-eval-"));
    tempDirs.push(workspaceRoot);
    const task = await db.task.create({
      data: {
        instruction: "recover the interrupted task",
        plan: { goal: "g", steps: [{ title: "one" }, { title: "two" }] },
        steps: {
          create: [
            { ordinal: 1, title: "one", instruction: "do one", status: "COMPLETED", output: "first done" },
            { ordinal: 2, title: "two", instruction: "do two", status: "PENDING" }
          ]
        }
      }
    });
    createdTaskIds.push(task.id);

    const firstClaim = await claimTask(task.id, "worker-a");
    expect(firstClaim?.generation).toBe(1);
    await db.task.update({
      where: { id: task.id },
      data: { heartbeatAt: new Date(Date.now() - 60_000) }
    });

    const takeover = await claimTask(task.id, "worker-b");
    expect(takeover?.generation).toBe(2);
    expect(takeover?.task.workerId).toBe("worker-b");

    await expect(withClaim(task.id, 1, async () => "stale write")).rejects.toBeInstanceOf(StaleClaimError);

    const prompts: string[] = [];
    const runTurn = vi.fn(async (input: { userMessage: string }) => {
      prompts.push(input.userMessage);
      return turn("second output");
    });

    const outcome = await executeTask({
      taskId: task.id,
      generation: 2,
      workspaceRoot,
      retentionDays: 30,
      approvalTtlHours: 24,
      modelName: "fake-model",
      client: {} as OllamaClient,
      linkedHistory: [],
      runTurn: runTurn as never
    });

    expect(outcome).toBe("COMPLETED");
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect(prompts[0]).toContain("do two");
    expect(prompts[0]).not.toContain("do one");

    const updated = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(updated.status).toBe("COMPLETED");
    expect(updated.result).toBe("second output");
    const steps = await db.taskStep.findMany({ where: { taskId: task.id }, orderBy: { ordinal: "asc" } });
    expect(steps.map((step) => step.status)).toEqual(["COMPLETED", "COMPLETED"]);
    expect(steps[0]?.output).toBe("first done");
    expect(steps[1]?.output).toBe("second output");

    await expect(withClaim(task.id, 1, async () => "stale write after completion")).rejects.toBeInstanceOf(StaleClaimError);
  });
});
