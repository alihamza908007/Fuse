import type { Job } from "pg-boss";
import { db } from "@fuse/database";
import {
  StaleClaimError,
  proposeConversationMemories,
  recordAgentRunEvent,
  runAgentTurn,
  saveConversationSummary,
  type AgentTurnInput,
  type AgentTurnResult
} from "@fuse/agent";
import type { OllamaClient } from "@fuse/ollama";
import { AgentRunJobSchema, type AgentRunJobData } from "@fuse/queue";
import { visibleBranch } from "@fuse/tasks";
import { loadEnv } from "@fuse/config";
import { loadMcpToolsForRun, recordSkillUsage, resolveSkillsForText, type ResolvedSkill } from "@fuse/extensions";

const SUMMARY_MIN_MESSAGES = 20;
const SUMMARY_MIN_NEW_MESSAGES = 10;
const STALE_RUN_MS = 90_000;

export interface AgentRunHandlerDeps {
  workerId: string;
  ollama: OllamaClient;
  runTurn?: (input: AgentTurnInput) => Promise<AgentTurnResult>;
  proposeMemories?: typeof proposeConversationMemories;
  summarize?: (conversationId: string, modelName: string, signal: AbortSignal) => Promise<void>;
}

/**
 * Processes one `agent-run` job. The DB claim is atomic and increments the
 * generation; a worker whose generation is no longer current writes nothing.
 */
export async function handleAgentRun(job: Job<AgentRunJobData>, deps: AgentRunHandlerDeps): Promise<void> {
  const { runId } = AgentRunJobSchema.parse(job.data);
  const now = new Date();
  const claimed = await db.agentRun.updateMany({
    where: { id: runId, status: "QUEUED" },
    data: {
      status: "RUNNING",
      workerId: deps.workerId,
      startedAt: now,
      heartbeatAt: now,
      attempt: { increment: 1 },
      claimGeneration: { increment: 1 }
    }
  });
  if (claimed.count !== 1) return;

  const run = await db.agentRun.findUnique({
    where: { id: runId },
    include: {
      userMessage: true,
      conversation: {
        include: {
          messages: { orderBy: { createdAt: "asc" }, include: { regenerationChildren: { select: { id: true } } } }
        }
      }
    }
  });
  if (!run) return;
  const generation = run.claimGeneration;

  if (run.cancelRequested) {
    await db.agentRun.update({ where: { id: runId }, data: { status: "CANCELLED", completedAt: new Date() } });
    const memoryRoot = loadEnv().FUSE_MEMORY_DIR;
    const resolved = await resolveSkillsForText(run.userMessage.content, {
      requestedSkills: run.requestedSkills ?? [],
      memoryRoot
    }).catch(() => null);
    if (resolved?.selected.length) {
      await recordSkillUsage(resolved.selected.map((skill) => ({
        skillId: skill.id,
        runId,
        matchedBy: skill.matchedBy,
        outcome: "CANCELLED"
      })));
    }
    return;
  }

  const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
  if (!role?.enabled || !role.modelName) {
    const message = "Choose a primary Ollama model in Setup before starting a conversation.";
    await db.agentRun.update({ where: { id: runId }, data: { status: "FAILED", error: message, completedAt: new Date() } });
    return;
  }
  const modelName = role.modelName;

  const capabilities: string[] = await deps.ollama
    .inspectModel(modelName)
    .then((info) => info.capabilities)
    .catch((): string[] => []);
  const toolsEnabled = capabilities.includes("tools");

  const controller = new AbortController();
  const heartbeat = setInterval(() => {
    void db.agentRun
      .updateMany({ where: { id: runId, claimGeneration: generation }, data: { heartbeatAt: new Date() } })
      .catch(() => undefined);
  }, 5_000);
  const cancellationPoll = setInterval(() => {
    void db.agentRun
      .findUnique({ where: { id: runId }, select: { cancelRequested: true } })
      .then((current) => {
        if (current?.cancelRequested) controller.abort();
      })
      .catch(() => undefined);
  }, 1_000);
  const signal = AbortSignal.any([controller.signal, job.signal]);

  const onEvent = async (type: string, data: Record<string, unknown>): Promise<void> => {
    await recordAgentRunEvent(runId, type, data, generation);
  };

  const requestedSkills = run.requestedSkills ?? [];
  const memoryRoot = loadEnv().FUSE_MEMORY_DIR;
  const runStartedAt = Date.now();
  const resolvedSkills = await resolveSkillsForText(run.userMessage.content, { requestedSkills, memoryRoot }).catch(() => null);
  const skillContext = resolvedSkills && resolvedSkills.context.skills.length > 0 ? resolvedSkills.context : undefined;
  for (const skill of resolvedSkills?.selected ?? []) {
    await onEvent("skill.matched", { slug: skill.slug, name: skill.name, matchedBy: skill.matchedBy }).catch(() => undefined);
  }
  if (resolvedSkills?.ignoredRequestedSkills?.length) {
    await onEvent("skill.selection_ignored", { slugs: resolvedSkills.ignoredRequestedSkills }).catch(() => undefined);
  }
  const recordUsage = async (outcome: "COMPLETED" | "FAILED" | "CANCELLED"): Promise<void> => {
    const selected: ResolvedSkill[] = resolvedSkills?.selected ?? [];
    if (selected.length === 0) return;
    const durationMs = Math.max(0, Date.now() - runStartedAt);
    await recordSkillUsage(selected.map((skill) => ({
      skillId: skill.id,
      runId,
      matchedBy: skill.matchedBy,
      outcome,
      durationMs
    })));
  };

  const visible = visibleBranch(run.conversation.messages, run.regeneratesFromId);
  const userMessageIndex = visible.findIndex((message) => message.id === run.userMessageId);
  const history = (userMessageIndex >= 0 ? visible.slice(0, userMessageIndex + 1) : visible).map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt
  }));

  const mcpTools = toolsEnabled
    ? await loadMcpToolsForRun({ onEvent }).catch(() => [])
    : [];

  let result: AgentTurnResult;
  try {
    result = await (deps.runTurn ?? runAgentTurn)({
      runId,
      conversationId: run.conversationId,
      modelName,
      toolsEnabled,
      userMessage: run.userMessage.content,
      history,
      client: deps.ollama,
      signal,
      onEvent,
      skillContext,
      extraTools: mcpTools.length > 0 ? mcpTools : undefined
    });
  } catch (error) {
    clearInterval(heartbeat);
    clearInterval(cancellationPoll);
    if (error instanceof StaleClaimError || job.signal.aborted) return;
    const latest = await db.agentRun.findUnique({ where: { id: runId }, select: { cancelRequested: true } }).catch(() => null);
    if (latest?.cancelRequested) {
      await db.agentRun.updateMany({
        where: { id: runId, claimGeneration: generation },
        data: { status: "CANCELLED", completedAt: new Date() }
      });
      await recordUsage("CANCELLED");
      return;
    }
    const message = error instanceof Error ? error.message : "The agent run failed.";
    await db.agentRun.updateMany({
      where: { id: runId, claimGeneration: generation },
      data: { status: "QUEUED", workerId: null, heartbeatAt: null, error: message.slice(0, 500), availableAt: new Date() }
    });
    throw error;
  } finally {
    clearInterval(heartbeat);
    clearInterval(cancellationPoll);
  }

  const latest = await db.agentRun.findUnique({ where: { id: runId }, select: { cancelRequested: true } });
  if (latest?.cancelRequested) {
    await db.agentRun.updateMany({
      where: { id: runId, claimGeneration: generation },
      data: { status: "CANCELLED", completedAt: new Date() }
    });
    await recordUsage("CANCELLED");
    return;
  }

  const completedAt = new Date();
  try {
    await db.$transaction(async (tx) => {
      const fenced = await tx.agentRun.updateMany({
        where: { id: runId, claimGeneration: generation, status: "RUNNING" },
        data: {
          status: "COMPLETED",
          completedAt,
          error: null,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens
        }
      });
      if (fenced.count !== 1) throw new StaleClaimError();
      await tx.message.create({
        data: {
          conversationId: run.conversationId,
          role: "ASSISTANT",
          content: result.content,
          modelName,
          regeneratesMessageId: run.regeneratesFromId ?? null
        }
      });
      await tx.conversation.update({ where: { id: run.conversationId }, data: { updatedAt: completedAt } });
    });
  } catch (error) {
    if (error instanceof StaleClaimError) return;
    throw error;
  }

  const stillCurrent = await db.agentRun.updateMany({
    where: { id: runId, claimGeneration: generation, status: "COMPLETED" },
    data: { heartbeatAt: new Date() }
  });
  if (stillCurrent.count !== 1) return;

  await recordUsage("COMPLETED");

  await Promise.allSettled([
    (deps.proposeMemories ?? proposeConversationMemories)({
      runId,
      modelName,
      userContent: run.userMessage.content,
      assistantContent: result.content,
      client: deps.ollama,
      signal,
      onEvent
    }),
    (deps.summarize ?? ((conversationId, model, abortSignal) => summarizeIfNeeded(conversationId, model, deps.ollama, abortSignal)))(run.conversationId, modelName, signal)
  ]);
}

async function summarizeIfNeeded(conversationId: string, modelName: string, client: OllamaClient, signal: AbortSignal): Promise<void> {
  const messages = await db.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    select: { id: true, role: true, content: true }
  });
  if (messages.length < SUMMARY_MIN_MESSAGES) return;
  const existing = await db.conversationSummary.findFirst({
    where: { conversationId },
    orderBy: { createdAt: "desc" }
  });
  const throughIndex = existing?.throughMessageId
    ? messages.findIndex((message) => message.id === existing.throughMessageId)
    : -1;
  if (messages.length - 1 - throughIndex < SUMMARY_MIN_NEW_MESSAGES) return;
  const last = messages[messages.length - 1];
  if (!last || signal.aborted) return;
  await saveConversationSummary({
    conversationId,
    throughMessageId: last.id,
    currentSummary: existing?.content ?? null,
    messages: messages.map((message) => ({ role: message.role.toLowerCase(), content: message.content })),
    client,
    modelName,
    signal
  });
}

/**
 * Terminal failure from the `agent-run-dlq`: fail only a run that no live
 * worker owns (stale heartbeat). A fresh claim means another attempt is active.
 */
export async function failAgentRunFromDlq(runId: string, message?: string): Promise<boolean> {
  const error = (message?.trim() || "The agent run failed after repeated worker restarts.").slice(0, 500);
  const updated = await db.agentRun.updateMany({
    where: {
      id: runId,
      status: { in: ["QUEUED", "RUNNING"] },
      OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(Date.now() - STALE_RUN_MS) } }]
    },
    data: { status: "FAILED", error, completedAt: new Date() }
  });
  if (updated.count !== 1) return false;
  const run = await db.agentRun.findUnique({
    where: { id: runId },
    select: {
      requestedSkills: true,
      startedAt: true,
      userMessage: { select: { content: true } }
    }
  });
  if (!run?.userMessage) return true;
  const memoryRoot = loadEnv().FUSE_MEMORY_DIR;
  const resolved = await resolveSkillsForText(run.userMessage.content, {
    requestedSkills: run.requestedSkills ?? [],
    memoryRoot
  }).catch(() => null);
  if (resolved && resolved.selected.length > 0) {
    const durationMs = Math.max(0, Date.now() - (run.startedAt?.getTime() ?? Date.now()));
    await recordSkillUsage(resolved.selected.map((skill) => ({
      skillId: skill.id,
      runId,
      matchedBy: skill.matchedBy,
      outcome: "FAILED",
      durationMs
    })));
  }
  return true;
}
