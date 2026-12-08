import { hostname } from "node:os";
import { createLogger } from "@fuse/observability";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import {
  proposeConversationMemories,
  recordAgentRunEvent,
  runAgentTurn,
  saveConversationSummary
} from "@fuse/agent";
import { visibleBranch } from "./history";

const logger = createLogger("worker");
const env = loadEnv();
const ollama = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 120_000 });
const workerId = `${hostname()}-${process.pid}`;
const activeRuns = new Map<string, AbortController>();
const STALE_RUN_MS = 90_000;
const REAP_INTERVAL_MS = 30_000;
const MAX_RUN_ATTEMPTS = 3;
const SUMMARY_MIN_MESSAGES = 20;
const SUMMARY_MIN_NEW_MESSAGES = 10;
let shuttingDown = false;
let lastReapAt = 0;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => { shuttingDown = true; });
}

async function claimRun(runId: string): Promise<void> {
  const run = await db.agentRun.findUnique({
    where: { id: runId },
    include: {
      userMessage: true,
      conversation: {
        include: {
          messages: {
            orderBy: { createdAt: "asc" },
            include: { regenerationChildren: { select: { id: true } } }
          }
        }
      }
    }
  });
  if (!run) return;
  if (run.cancelRequested) {
    await db.agentRun.update({ where: { id: runId }, data: { status: "CANCELLED", completedAt: new Date() } });
    return;
  }

  const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
  if (!role?.enabled || !role.modelName) {
    throw new Error("Choose a primary Ollama model in Setup before starting a conversation.");
  }
  const modelName = role.modelName;
  const startedAt = new Date();
  await db.agentRun.update({
    where: { id: runId },
    data: { status: "RUNNING", modelName, startedAt, workerId, heartbeatAt: startedAt }
  });

  const capabilities: string[] = await ollama
    .inspectModel(modelName)
    .then((info) => info.capabilities)
    .catch((): string[] => []);
  const toolsEnabled = capabilities.includes("tools");

  const controller = new AbortController();
  activeRuns.set(runId, controller);
  const heartbeat = setInterval(() => {
    void db.agentRun
      .update({ where: { id: runId }, data: { heartbeatAt: new Date() } })
      .catch(() => undefined);
  }, 5_000);
  const cancellationPoll = setInterval(() => {
    void db.agentRun
      .findUnique({ where: { id: runId }, select: { cancelRequested: true } })
      .then((current) => { if (current?.cancelRequested) controller.abort(); })
      .catch(() => undefined);
  }, 1_000);

  const onEvent = async (type: string, data: Record<string, unknown>): Promise<void> => {
    await recordAgentRunEvent(runId, type, data);
  };
  const visible = visibleBranch(run.conversation.messages, run.regeneratesFromId);
  const history = visible.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt
  }));

  let result: Awaited<ReturnType<typeof runAgentTurn>>;
  try {
    result = await runAgentTurn({
      runId,
      conversationId: run.conversationId,
      modelName,
      toolsEnabled,
      userMessage: run.userMessage.content,
      history,
      client: ollama,
      signal: controller.signal,
      onEvent
    });
  } finally {
    clearInterval(heartbeat);
    clearInterval(cancellationPoll);
    activeRuns.delete(runId);
  }

  const latest = await db.agentRun.findUnique({
    where: { id: runId },
    select: { cancelRequested: true }
  });
  if (latest?.cancelRequested) {
    await db.agentRun.update({ where: { id: runId }, data: { status: "CANCELLED", completedAt: new Date() } });
    return;
  }

  const completedAt = new Date();
  await db.$transaction([
    db.message.create({
      data: {
        conversationId: run.conversationId,
        role: "ASSISTANT",
        content: result.content,
        modelName,
        regeneratesMessageId: run.regeneratesFromId ?? null
      }
    }),
    db.agentRun.update({
      where: { id: runId },
      data: {
        status: "COMPLETED",
        completedAt,
        error: null,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens
      }
    }),
    db.conversation.update({ where: { id: run.conversationId }, data: { updatedAt: completedAt } })
  ]);

  await Promise.allSettled([
    proposeConversationMemories({
      runId,
      modelName,
      userContent: run.userMessage.content,
      assistantContent: result.content,
      client: ollama,
      signal: controller.signal,
      onEvent
    }),
    summarizeIfNeeded(run.conversationId, modelName)
  ]);
}

async function summarizeIfNeeded(conversationId: string, modelName: string): Promise<void> {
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
  if (!last) return;
  await saveConversationSummary({
    conversationId,
    throughMessageId: last.id,
    currentSummary: existing?.content ?? null,
    messages: messages.map((message) => ({ role: message.role.toLowerCase(), content: message.content })),
    client: ollama,
    modelName
  });
}

async function reapStaleRuns(): Promise<void> {
  const now = Date.now();
  if (now - lastReapAt < REAP_INTERVAL_MS) return;
  lastReapAt = now;
  const cutoff = new Date(now - STALE_RUN_MS);
  const requeued = await db.agentRun.updateMany({
    where: { status: "RUNNING", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: cutoff } }] },
    data: { status: "QUEUED", workerId: null, heartbeatAt: null, availableAt: new Date() }
  });
  if (requeued.count) logger.warn("Requeued stale agent runs", { count: requeued.count });
  const exhausted = await db.agentRun.updateMany({
    where: { status: "QUEUED", attempt: { gte: MAX_RUN_ATTEMPTS } },
    data: {
      status: "FAILED",
      error: "The agent run failed after repeated worker restarts.",
      completedAt: new Date()
    }
  });
  if (exhausted.count) logger.warn("Failed agent runs past attempt limit", { count: exhausted.count });
}

async function pollOnce(): Promise<void> {
  await reapStaleRuns();
  const candidate = await db.agentRun.findFirst({
    where: { status: "QUEUED", availableAt: { lte: new Date() } },
    orderBy: { createdAt: "asc" },
    select: { id: true }
  });
  if (!candidate) return;
  const claimed = await db.agentRun.updateMany({
    where: { id: candidate.id, status: "QUEUED" },
    data: {
      status: "RUNNING",
      workerId,
      startedAt: new Date(),
      heartbeatAt: new Date(),
      attempt: { increment: 1 }
    }
  });
  if (claimed.count !== 1) return;
  try {
    await claimRun(candidate.id);
  } catch (error) {
    const current = await db.agentRun
      .findUnique({ where: { id: candidate.id }, select: { cancelRequested: true } })
      .catch(() => null);
    if (current?.cancelRequested) {
      await db.agentRun.update({ where: { id: candidate.id }, data: { status: "CANCELLED", completedAt: new Date() } });
      return;
    }
    const message = error instanceof Error ? error.message : "The agent run failed.";
    logger.error("Agent run failed", { runId: candidate.id, message });
    await db.agentRun.update({
      where: { id: candidate.id },
      data: { status: "FAILED", error: message.slice(0, 500), completedAt: new Date() }
    });
  }
}

async function main(): Promise<void> {
  logger.info(`Worker starting (id=${workerId})`);
  await db.$connect();
  const heartbeat = () => db.workerHeartbeat.upsert({
    where: { workerId },
    update: { lastSeenAt: new Date(), version: "0.1.0" },
    create: { workerId, lastSeenAt: new Date(), version: "0.1.0" }
  }).catch((error) => logger.error("Worker heartbeat failed", { message: error instanceof Error ? error.message : "Unknown error" }));
  await heartbeat();
  const heartbeatTimer = setInterval(() => { void heartbeat(); }, 5_000);
  while (!shuttingDown) {
    try {
      await pollOnce();
    } catch (error) {
      logger.error("Worker poll failed", { message: error instanceof Error ? error.message : "Unknown error" });
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  clearInterval(heartbeatTimer);
  await db.$disconnect();
  logger.info("Worker stopped");
}

main().catch((error) => { logger.error("Fatal worker error", { message: error instanceof Error ? error.message : "Unknown error" }); process.exit(1); });
