import { CreateTaskInputSchema, ListTasksQuerySchema } from "@fuse/contracts";
import { db, Prisma } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import { visibleBranch } from "@fuse/tasks";
import { enqueueTaskFromWeb } from "../../../../lib/queue";
import { isSameOriginMutation } from "../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(code: string, message: string, status: number) {
  return Response.json({ error: { code, message } }, { status });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = ListTasksQuerySchema.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    conversationId: url.searchParams.get("conversationId") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined
  });
  if (!parsed.success) return errorResponse("INVALID_QUERY", "Task query parameters are invalid.", 422);

  const { status, conversationId, cursor, limit } = parsed.data;
  const tasks = await db.task.findMany({
    where: { ...(status ? { status } : {}), ...(conversationId ? { conversationId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: limit + 1,
    include: { steps: { select: { status: true } }, conversation: { select: { id: true, title: true } } }
  });
  const hasMore = tasks.length > limit;
  const page = tasks.slice(0, limit);
  const nextCursor = hasMore ? page.at(-1)?.id ?? null : null;
  return Response.json({
    items: page.map(({ steps, ...task }) => ({
      ...task,
      completedSteps: steps.filter((step) => step.status === "COMPLETED").length,
      totalSteps: steps.length
    })),
    nextCursor
  });
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return errorResponse("CROSS_ORIGIN", "Cross-origin request denied.", 403);
  const body = CreateTaskInputSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return errorResponse("INVALID_TASK", "Provide an instruction between 1 and 20,000 characters.", 422);
  const input = body.data;

  if (input.idempotencyKey) {
    const existing = await db.task.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return Response.json({ task: existing }, { status: 200 });
  }

  if (input.sourceMessageId && !input.conversationId) return errorResponse("INVALID_SOURCE", "A source message requires a conversationId.", 422);
  const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } }).catch(() => null);
  if (!role?.enabled || !role.modelName) return errorResponse("PRIMARY_MODEL_REQUIRED", "Assign a primary model in Setup before creating tasks.", 409);

  const env = loadEnv();
  const client = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL });
  let capabilities: string[];
  try {
    capabilities = (await client.inspectModel(role.modelName)).capabilities;
  } catch {
    return errorResponse("PRIMARY_MODEL_UNAVAILABLE", "The primary model is unavailable. Check Ollama in Setup.", 409);
  }
  if (!capabilities.includes("tools")) {
    return errorResponse("MODEL_LACKS_TOOLS", "Assign a tool-capable primary model in Setup before creating tasks.", 422);
  }

  let sourceMessageId = input.sourceMessageId;
  if (input.conversationId) {
    const conversation = await db.conversation.findUnique({
      where: { id: input.conversationId },
      include: { messages: { orderBy: { createdAt: "asc" }, include: { regenerationChildren: { select: { id: true } } } } }
    });
    if (!conversation) return errorResponse("CONVERSATION_NOT_FOUND", "Conversation not found.", 404);
    const visible = visibleBranch(conversation.messages, null);
    if (sourceMessageId && !visible.some((message) => message.id === sourceMessageId)) {
      return errorResponse("INVALID_SOURCE", "The source message is not visible in this conversation branch.", 422);
    }
    sourceMessageId ??= visible.at(-1)?.id;
  }

  const title = input.title ?? (input.instruction.split(/\r?\n/, 1)[0] ?? "Task").slice(0, 120);
  try {
    const task = await db.$transaction(async (tx) => {
      const created = await tx.task.create({
        data: {
          title,
          instruction: input.instruction,
          priority: input.priority,
          idempotencyKey: input.idempotencyKey,
          conversationId: input.conversationId,
          sourceMessageId
        }
      });
      await tx.task.update({ where: { id: created.id }, data: { logSequence: { increment: 1 } } });
      await tx.taskLog.create({ data: { taskId: created.id, sequence: 1, level: "info", type: "task.created", message: "Task created.", data: { priority: input.priority } } });
      if (input.conversationId) {
        await tx.conversationTaskLink.create({
          data: { conversationId: input.conversationId, taskId: created.id, messageId: sourceMessageId ?? null }
        });
      }
      await tx.auditEvent.create({ data: { actor: "user", action: "task_created", targetType: "task", targetId: created.id, metadata: { conversationId: input.conversationId ?? null } satisfies Prisma.InputJsonObject } });
      return created;
    });

    try {
      await enqueueTaskFromWeb(task.id, task.priority);
      return Response.json({ task }, { status: 202 });
    } catch {
      return errorResponse("QUEUE_UNAVAILABLE", "The task was saved but could not be queued. The worker will retry it automatically.", 503);
    }
  } catch (error) {
    if (input.idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await db.task.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return Response.json({ task: existing }, { status: 200 });
    }
    return errorResponse("TASK_CREATE_FAILED", "Could not create the task.", 503);
  }
}
