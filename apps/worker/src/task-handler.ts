import type { Job } from "pg-boss";
import { db, type Task } from "@fuse/database";
import { StaleClaimError, type AgentHistoryMessage, type AgentTurnInput, type AgentTurnResult } from "@fuse/agent";
import type { OllamaClient } from "@fuse/ollama";
import { TaskJobSchema, type TaskJobData } from "@fuse/queue";
import { claimTask, executeTask, heartbeatTask, visibleBranch, withClaim } from "@fuse/tasks";

export interface TaskHandlerDeps {
  workerId: string;
  ollama: OllamaClient;
  workspaceRoot: string;
  retentionDays: number;
  approvalTtlHours: number;
  runTurn?: (input: AgentTurnInput) => Promise<AgentTurnResult>;
}

/**
 * Processes one `task-execute` job. Claims the task (incrementing the fencing
 * generation), resolves the PRIMARY model, freezes linked history at the task's
 * source message, then runs the executor. A lost claim returns silently.
 */
export async function handleTask(job: Job<TaskJobData>, deps: TaskHandlerDeps): Promise<void> {
  const { taskId } = TaskJobSchema.parse(job.data);
  const claimed = await claimTask(taskId, deps.workerId);
  if (!claimed) return;
  const { generation } = claimed;
  const task = claimed.task;

  const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
  if (!role?.enabled || !role.modelName) {
    await failClaimedTask(taskId, generation, "Assign a tool-capable primary model in Setup before creating tasks.");
    return;
  }
  const modelName = role.modelName;
  const capabilities: string[] = await deps.ollama
    .inspectModel(modelName)
    .then((info) => info.capabilities)
    .catch((): string[] => []);
  if (!capabilities.includes("tools")) {
    await failClaimedTask(taskId, generation, "Assign a tool-capable primary model in Setup before creating tasks.");
    return;
  }

  const linkedHistory = await loadLinkedHistory(task);
  const cancelController = new AbortController();
  const heartbeat = setInterval(() => {
    void heartbeatTask(taskId, generation).catch(() => undefined);
  }, 5_000);
  const cancelPoll = setInterval(() => {
    if (job.signal.aborted) {
      cancelController.abort();
      return;
    }
    void db.task
      .findUnique({ where: { id: taskId }, select: { cancelRequested: true } })
      .then((current) => {
        if (current?.cancelRequested) cancelController.abort();
      })
      .catch(() => undefined);
  }, 1_000);

  try {
    await executeTask({
      taskId,
      generation,
      workspaceRoot: deps.workspaceRoot,
      retentionDays: deps.retentionDays,
      approvalTtlHours: deps.approvalTtlHours,
      modelName,
      client: deps.ollama,
      linkedHistory,
      jobSignal: job.signal,
      cancelSignal: cancelController.signal,
      runTurn: deps.runTurn
    });
  } catch (error) {
    if (error instanceof StaleClaimError || job.signal.aborted) return;
    throw error;
  } finally {
    clearInterval(heartbeat);
    clearInterval(cancelPoll);
  }
}

async function failClaimedTask(taskId: string, generation: number, message: string): Promise<void> {
  await withClaim(taskId, generation, async (tx) => {
    const updated = await tx.task.update({
      where: { id: taskId },
      data: { status: "FAILED", error: message, completedAt: new Date(), logSequence: { increment: 1 } },
      select: { logSequence: true }
    });
    await tx.taskLog.create({
      data: { taskId, sequence: updated.logSequence, level: "error", type: "task.failed", message }
    });
  });
}

/** Conversation history frozen at the task's source message, never live. */
async function loadLinkedHistory(task: Task): Promise<AgentHistoryMessage[]> {
  if (!task.conversationId) return [];
  const messages = await db.message.findMany({
    where: { conversationId: task.conversationId },
    orderBy: { createdAt: "asc" },
    include: { regenerationChildren: { select: { id: true } } }
  });
  const visible = visibleBranch(messages, null);
  const cutoffIndex = task.sourceMessageId ? visible.findIndex((message) => message.id === task.sourceMessageId) : -1;
  const branch = cutoffIndex >= 0 ? visible.slice(0, cutoffIndex + 1) : visible;
  return branch.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt
  }));
}
