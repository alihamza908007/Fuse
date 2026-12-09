import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { CreateTaskInputSchema } from "../../packages/contracts/src";
import { TaskServiceError, createTask, getTaskDetail, setTaskRuntimeDepsForTests } from "../../apps/web/src/lib/tasks";
import { POST as createTaskRoute } from "../../apps/web/src/app/api/v1/tasks/route";
import { POST as retryRoute } from "../../apps/web/src/app/api/v1/tasks/[id]/retry/route";

const ORIGIN = "http://127.0.0.1:3210";

function request(path: string, body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

async function seedPrimary() {
  await db.modelRole.create({ data: { role: "PRIMARY", modelName: "fake-model", enabled: true } });
}

beforeEach(async () => {
  await db.conversation.deleteMany();
  await db.task.deleteMany();
  await db.modelRole.deleteMany();
});

afterAll(async () => {
  setTaskRuntimeDepsForTests(null);
  await db.$disconnect();
});

describe("task service", () => {
  it("rejects creation when PRIMARY lacks tools", async () => {
    await seedPrimary();
    await expect(
      createTask(CreateTaskInputSchema.parse({ instruction: "make a file" }), {
        inspectModel: async () => ({ capabilities: ["completion"] })
      })
    ).rejects.toMatchObject({ code: "MODEL_LACKS_TOOLS", status: 422 } satisfies Partial<TaskServiceError>);
    expect(await db.task.count()).toBe(0);
  });

  it("rejects creation when PRIMARY is not configured", async () => {
    await expect(
      createTask(CreateTaskInputSchema.parse({ instruction: "make a file" }), {
        inspectModel: async () => ({ capabilities: ["tools"] })
      })
    ).rejects.toMatchObject({ code: "PRIMARY_NOT_CONFIGURED", status: 409 });
  });

  it("creates a task and origin link", async () => {
    await seedPrimary();
    const enqueue = vi.fn().mockResolvedValue("job-1");
    const conversation = await db.conversation.create({ data: {} });
    const message = await db.message.create({ data: { conversationId: conversation.id, role: "USER", content: "do it" } });
    const task = await createTask(
      CreateTaskInputSchema.parse({ instruction: "do it", conversationId: conversation.id, sourceMessageId: message.id }),
      { inspectModel: async () => ({ capabilities: ["tools"] }), enqueue }
    );
    const link = await db.conversationTaskLink.findFirstOrThrow({ where: { taskId: task.id } });
    expect(link.messageId).toBe(message.id);
    expect(enqueue).toHaveBeenCalledWith(task.id, 0);
  });

  it("returns the existing task for a duplicate idempotency key", async () => {
    await seedPrimary();
    const input = CreateTaskInputSchema.parse({ instruction: "once", idempotencyKey: "key-1" });
    const deps = { inspectModel: async () => ({ capabilities: ["tools"] }) };
    const first = await createTask(input, deps);
    const second = await createTask(input, deps);
    expect(second.id).toBe(first.id);
    expect(await db.task.count()).toBe(1);
  });

  it("recovers the existing task when identical idempotent requests race", async () => {
    await seedPrimary();
    const input = CreateTaskInputSchema.parse({ instruction: "once", idempotencyKey: "concurrent-key" });
    let arrivals = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const deps = {
      inspectModel: async () => {
        arrivals += 1;
        if (arrivals === 2) release();
        await barrier;
        return { capabilities: ["tools"] };
      }
    };
    const [first, second] = await Promise.all([createTask(input, deps), createTask(input, deps)]);
    expect(first.id).toBe(second.id);
    expect(await db.task.count()).toBe(1);
  });

  it("freezes the source message when none is supplied", async () => {
    await seedPrimary();
    const conversation = await db.conversation.create({ data: {} });
    await db.message.create({ data: { conversationId: conversation.id, role: "USER", content: "first", createdAt: new Date("2026-01-01T00:00:00Z") } });
    const last = await db.message.create({
      data: { conversationId: conversation.id, role: "USER", content: "second", createdAt: new Date("2026-01-02T00:00:00Z") }
    });
    const task = await createTask(CreateTaskInputSchema.parse({ instruction: "do it", conversationId: conversation.id }), {
      inspectModel: async () => ({ capabilities: ["tools"] })
    });
    expect(task.sourceMessageId).toBe(last.id);
  });

  it("returns task detail with steps and logs", async () => {
    const task = await db.task.create({
      data: {
        instruction: "detail",
        steps: { create: [{ ordinal: 1, title: "one", instruction: "do one" }] }
      }
    });
    const detail = await getTaskDetail(task.id);
    expect(detail?.task.id).toBe(task.id);
    expect(detail?.steps).toHaveLength(1);
  });
});

describe("task routes", () => {
  it("rejects cross-origin mutations", async () => {
    const response = await createTaskRoute(request("/api/v1/tasks", { instruction: "x" }, "http://evil.example"));
    expect(response.status).toBe(403);
  });

  it("rejects an invalid create body", async () => {
    const response = await createTaskRoute(request("/api/v1/tasks", {}));
    expect(response.status).toBe(422);
  });

  it("returns 422 when the model lacks tools", async () => {
    await seedPrimary();
    setTaskRuntimeDepsForTests({ inspectModel: async () => ({ capabilities: ["completion"] }), enqueue: vi.fn() });
    const response = await createTaskRoute(request("/api/v1/tasks", { instruction: "make a file" }));
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("MODEL_LACKS_TOOLS");
  });

  it("returns 409 for an invalid action", async () => {
    const task = await db.task.create({ data: { instruction: "done", status: "COMPLETED" } });
    const response = await retryRoute(request(`/api/v1/tasks/${task.id}/retry`), { params: Promise.resolve({ id: task.id }) });
    expect(response.status).toBe(409);
  });
});
