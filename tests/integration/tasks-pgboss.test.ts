import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { createBoss, enqueueTask, QUEUE_NAMES, type PgBoss } from "../../packages/queue/src";
import { claimTask, executeTask, failTaskFromDlq } from "../../packages/tasks/src";
import type { OllamaClient } from "../../packages/ollama/src";

const SCHEMA = "pgboss_test";
let boss: PgBoss;

beforeAll(async () => {
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  boss = await createBoss({
    connectionString: process.env.DATABASE_URL_TEST!,
    applicationName: "fuse-test",
    schema: SCHEMA,
    supervise: false,
    schedule: false
  });
});

beforeEach(async () => {
  await db.task.deleteMany();
  await db.approval.deleteMany();
});

afterAll(async () => {
  await boss.stop({ graceful: false, timeout: 5_000 });
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.$disconnect();
});

describe("pg-boss task delivery", () => {
  it("delivers a task job and claims it once", async () => {
    const task = await db.task.create({ data: { instruction: "deliver" } });
    await enqueueTask(boss, task.id);
    const jobs = await boss.fetch<{ taskId: string }>(QUEUE_NAMES.taskExecute, { batchSize: 1 });
    expect(jobs?.[0]?.data).toEqual({ taskId: task.id });
    expect(await claimTask(task.id, "worker-a")).not.toBeNull();
    expect(await claimTask(task.id, "worker-b")).toBeNull();
  });

  it("re-sends PENDING work idempotently", async () => {
    const task = await db.task.create({ data: { instruction: "idempotent" } });
    const first = await enqueueTask(boss, task.id);
    expect(first).not.toBeNull();
    expect(await enqueueTask(boss, task.id)).toBeNull();
  });

  it("dead-letters exhausted work and fails the task", async () => {
    const task = await db.task.create({ data: { instruction: "dead letter" } });
    const source = "test-task-source";
    const target = "test-task-target";
    await boss.createQueue(target, { policy: "short", retryLimit: 0, expireInSeconds: 60, heartbeatSeconds: 30, notify: false });
    await boss.createQueue(source, {
      policy: "short",
      retryLimit: 0,
      expireInSeconds: 60,
      heartbeatSeconds: 30,
      notify: false,
      deadLetter: target
    });

    const sent = await boss.send(source, { taskId: task.id });
    expect(sent).not.toBeNull();
    const fetched = await boss.fetch<{ taskId: string }>(source, { batchSize: 1 });
    expect(fetched).toHaveLength(1);
    await boss.fail(source, fetched[0]!.id, { message: "handler exploded" });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const dead = await boss.fetch<{ taskId: string }>(target, { batchSize: 1 });
    expect(dead).toHaveLength(1);
    const changed = await failTaskFromDlq(dead[0]!.data.taskId, "handler exploded");
    expect(changed).toBe(true);
    const updated = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(updated.status).toBe("FAILED");
    expect(updated.error).toContain("handler exploded");
  });

  it("survives a simulated restart without repeating completed steps", async () => {
    const task = await db.task.create({
      data: {
        instruction: "restart",
        plan: { goal: "g", steps: [{ title: "one" }, { title: "two" }] },
        steps: {
          create: [
            { ordinal: 1, title: "one", instruction: "do one", status: "COMPLETED", output: "first done" },
            { ordinal: 2, title: "two", instruction: "do two", status: "PENDING" }
          ]
        }
      }
    });
    const claimed = await claimTask(task.id, "worker-a");
    const runTurn = vi.fn().mockResolvedValue({ content: "second", promptTokens: 1, completionTokens: 1, citations: [], toolCalls: 0, toolResults: [] });
    const outcome = await executeTask({
      taskId: task.id,
      generation: claimed!.generation,
      workspaceRoot: "/tmp/fuse-restart",
      retentionDays: 30,
      approvalTtlHours: 24,
      modelName: "fake",
      client: {} as OllamaClient,
      linkedHistory: [],
      runTurn
    });
    expect(outcome).toBe("COMPLETED");
    expect(runTurn).toHaveBeenCalledTimes(1);
    expect((await db.taskStep.findFirstOrThrow({ where: { taskId: task.id, ordinal: 1 } })).output).toBe("first done");
  });
});
