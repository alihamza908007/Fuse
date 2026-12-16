import type { Job } from "pg-boss";
import { db, type Task } from "@fuse/database";
import { runAgentTurn, StaleClaimError, type AgentHistoryMessage, type AgentTurnInput, type AgentTurnResult } from "@fuse/agent";
import type { OllamaClient } from "@fuse/ollama";
import { TaskJobSchema, type TaskJobData } from "@fuse/queue";
import { claimTask, executeTask, heartbeatTask, visibleBranch, withClaim } from "@fuse/tasks";
import { loadMcpToolsForRun, recordSkillUsage, resolveSkillsForText } from "@fuse/extensions";
import { emitTaskStatusEvent } from "./system-events";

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

  const baseRunTurn = deps.runTurn ?? runAgentTurn;
  const runTurn = async (input: AgentTurnInput): Promise<AgentTurnResult> => {
    const resolved = await resolveSkillsForText(input.userMessage, {}).catch(() => null);
    const skillContext = resolved && resolved.context.skills.length > 0 ? resolved.context : undefined;
    for (const skill of resolved?.selected ?? []) {
      await input.onEvent("skill.matched", { slug: skill.slug, name: skill.name, matchedBy: skill.matchedBy }).catch(() => undefined);
    }
    const taskId = typeof input.metadata?.taskId === "string" ? input.metadata.taskId : undefined;
    const mcpTools = input.toolsEnabled
      ? await loadMcpToolsForRun({ onEvent: input.onEvent }).catch(() => [])
      : [];
    const extraTools = [...(input.extraTools ?? []), ...mcpTools];
    try {
      const result = await baseRunTurn({ ...input, skillContext, extraTools: extraTools.length > 0 ? extraTools : undefined });
      if (resolved?.selected.length) {
        await recordSkillUsage(resolved.selected.map((skill) => ({
          skillId: skill.id,
          runId: input.runId,
          taskId,
          matchedBy: skill.matchedBy,
          outcome: "COMPLETED"
        })));
      }
      return result;
    } catch (error) {
      if (resolved?.selected.length) {
        await recordSkillUsage(resolved.selected.map((skill) => ({
          skillId: skill.id,
          runId: input.runId,
          taskId,
          matchedBy: skill.matchedBy,
          outcome: "FAILED"
        })));
      }
      throw error;
    }
  };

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
      runTurn
    });
    await emitCurrentTaskStatus(taskId);
  } catch (error) {
    if (error instanceof StaleClaimError || job.signal.aborted) return;
    await emitCurrentTaskStatus(taskId);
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
  await emitCurrentTaskStatus(taskId);
}

/** Emits one terminal task-status event when the task reached a terminal state. */
async function emitCurrentTaskStatus(taskId: string): Promise<void> {
  const current = await db.task.findUnique({ where: { id: taskId }, select: { status: true } }).catch(() => null);
  if (current) await emitTaskStatusEvent(taskId, current.status).catch(() => undefined);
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
