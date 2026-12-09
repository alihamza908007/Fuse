import { db, type Task } from "@fuse/database";
import type { CreateTaskInput, ListTasksQuery, TaskStatus } from "@fuse/contracts";

export class TaskServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "TaskServiceError";
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export interface CreateTaskDeps {
  inspectModel: (model: string) => Promise<{ capabilities: string[] }>;
  enqueue?: (taskId: string, priority: number) => Promise<unknown>;
}

export interface TaskDetail {
  task: Task;
  steps: Array<Record<string, unknown>>;
  checkpoints: Array<Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
  artifacts: Array<Record<string, unknown>>;
  approvals: Array<Record<string, unknown>>;
}

const PRIMARY_ROLE = "PRIMARY" as const;

/** Enforces the tool-capability gate described in the design (§9.9). */
async function assertToolCapablePrimary(deps: CreateTaskDeps): Promise<void> {
  const role = await db.modelRole.findUnique({ where: { role: PRIMARY_ROLE } });
  if (!role?.enabled || !role.modelName) {
    throw new TaskServiceError(409, "PRIMARY_NOT_CONFIGURED", "Assign a primary model in Setup before creating tasks.");
  }
  const info = await deps.inspectModel(role.modelName).catch(() => {
    throw new TaskServiceError(409, "OLLAMA_UNREACHABLE", "Ollama is unreachable. Check the local service and try again.");
  });
  if (!info.capabilities.includes("tools")) {
    throw new TaskServiceError(
      422,
      "MODEL_LACKS_TOOLS",
      "Assign a tool-capable primary model in Setup before creating tasks."
    );
  }
}

/**
 * Creates a task, freezing the linked conversation at its source message and
 * enqueueing the first execution. The capability gate runs before any row is
 * written, so a non-tool model can never create a task that would "complete"
 * with prose instead of artifacts.
 */
export async function createTask(input: CreateTaskInput, deps: CreateTaskDeps): Promise<Task> {
  if (input.idempotencyKey) {
    const existing = await db.task.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return existing;
  }

  await assertToolCapablePrimary(deps);

  let sourceMessageId = input.sourceMessageId ?? null;
  if (input.conversationId) {
    const conversation = await db.conversation.findUnique({ where: { id: input.conversationId }, select: { id: true } });
    if (!conversation) throw new TaskServiceError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");

    if (input.sourceMessageId) {
      const message = await db.message.findFirst({
        where: { id: input.sourceMessageId, conversationId: input.conversationId },
        select: { id: true }
      });
      if (!message) throw new TaskServiceError(422, "SOURCE_MESSAGE_INVALID", "The source message is not in this conversation.");
    } else {
      const latest = await db.message.findFirst({
        where: { conversationId: input.conversationId, regenerationChildren: { none: {} } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true }
      });
      sourceMessageId = latest?.id ?? null;
    }
  } else if (input.sourceMessageId) {
    throw new TaskServiceError(422, "SOURCE_MESSAGE_INVALID", "A source message requires a conversation.");
  }

  let task: Task;
  try {
    task = await db.$transaction(async (tx) => {
      const created = await tx.task.create({
        data: {
          title: input.title ?? null,
          instruction: input.instruction,
          priority: input.priority,
          idempotencyKey: input.idempotencyKey ?? null,
          conversationId: input.conversationId ?? null,
          sourceMessageId
        }
      });
      if (input.conversationId) {
        await tx.conversationTaskLink.create({
          data: { conversationId: input.conversationId, taskId: created.id, messageId: sourceMessageId, relation: "ORIGIN" }
        });
      }
      return created;
    });
  } catch (error) {
    if (!input.idempotencyKey || !isUniqueConstraintError(error)) throw error;
    const existing = await db.task.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (!existing) throw error;
    return existing;
  }

  if (deps.enqueue) {
    await deps.enqueue(task.id, task.priority).catch(() => undefined);
  }
  return task;
}

export async function getTaskDetail(taskId: string): Promise<TaskDetail | null> {
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task) return null;
  const [steps, checkpoints, logs, artifacts, approvals] = await Promise.all([
    db.taskStep.findMany({ where: { taskId }, orderBy: { ordinal: "asc" } }),
    db.taskCheckpoint.findMany({ where: { taskId }, orderBy: { sequence: "desc" }, take: 20 }),
    db.taskLog.findMany({ where: { taskId }, orderBy: { sequence: "desc" }, take: 50 }),
    db.artifact.findMany({ where: { taskId, deletedAt: null }, orderBy: { createdAt: "asc" } }),
    db.approval.findMany({ where: { taskId }, orderBy: { createdAt: "desc" }, take: 20 })
  ]);
  return {
    task,
    steps: steps as unknown as Array<Record<string, unknown>>,
    checkpoints: checkpoints as unknown as Array<Record<string, unknown>>,
    logs: logs.reverse() as unknown as Array<Record<string, unknown>>,
    artifacts: artifacts as unknown as Array<Record<string, unknown>>,
    approvals: approvals as unknown as Array<Record<string, unknown>>
  };
}

export interface TaskListResult {
  tasks: Task[];
  nextCursor: string | null;
}

export async function listTasks(query: ListTasksQuery): Promise<TaskListResult> {
  const tasks = await db.task.findMany({
    where: query.status ? { status: query.status as TaskStatus } : undefined,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {})
  });
  return { tasks, nextCursor: tasks.length === query.limit ? (tasks[tasks.length - 1]?.id ?? null) : null };
}

/** Runtime dependencies for routes: real Ollama inspection and pg-boss enqueue. */
let runtimeDepsOverride: CreateTaskDeps | null = null;

/** Test seam: replace the runtime dependencies for route tests. */
export function setTaskRuntimeDepsForTests(deps: CreateTaskDeps | null): void {
  runtimeDepsOverride = deps;
}

export async function taskRuntimeDeps(): Promise<CreateTaskDeps> {
  if (runtimeDepsOverride) return runtimeDepsOverride;
  const { loadEnv } = await import("@fuse/config");
  const { OllamaClient } = await import("@fuse/ollama");
  const { enqueueTask } = await import("@fuse/queue");
  const { getBoss } = await import("./queue");
  const env = loadEnv();
  const client = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 30_000 });
  return {
    inspectModel: (model) => client.inspectModel(model),
    enqueue: async (taskId, priority) => enqueueTask(await getBoss(), taskId, priority)
  };
}

export function serviceErrorResponse(error: unknown): Response {
  if (error instanceof TaskServiceError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  return Response.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
}

export async function enqueueTaskById(taskId: string): Promise<void> {
  const { enqueueTask } = await import("@fuse/queue");
  const { getBoss } = await import("./queue");
  const task = await db.task.findUnique({ where: { id: taskId }, select: { priority: true } });
  await enqueueTask(await getBoss(), taskId, task?.priority ?? 0);
}
