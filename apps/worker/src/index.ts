import { hostname } from "node:os";
import type { Job } from "pg-boss";
import { createLogger } from "@fuse/observability";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import { AgentRunJobSchema, TaskJobSchema, type AgentRunJobData, type TaskJobData } from "@fuse/contracts";
import { createBoss, enqueueAgentRun, enqueueTask, QUEUE_NAMES, stopBoss } from "@fuse/queue";
import { StaleClaimError, proposeConversationMemories, recordAgentRunEvent, runAgentTurn, saveConversationSummary, type AgentHistoryMessage } from "@fuse/agent";
import { appendTaskLogInTransaction, claimTask, executeTask, expireApprovals, failTaskFromDlq, heartbeatTask, visibleBranch, withClaim, writeTaskCheckpointInTransaction } from "@fuse/tasks";

const logger = createLogger("worker");
const env = loadEnv();
const ollama = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 120_000 });
const workerId = `${hostname()}-${process.pid}`;
const activeRuns = new Map<string, AbortController>();
const STALE_RUN_MS = 30_000;
const RECONCILE_INTERVAL_MS = 60_000;
const SUMMARY_MIN_MESSAGES = 20;
const SUMMARY_MIN_NEW_MESSAGES = 10;
let shuttingDown = false;
let shutdownResolve: () => void = () => undefined;
const shutdownSignal = new Promise<void>((resolve) => { shutdownResolve = resolve; });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    shuttingDown = true;
    shutdownResolve();
  });
}

async function updateClaimedRun(runId: string, generation: number, data: Parameters<typeof db.agentRun.updateMany>[0]["data"]): Promise<void> {
  const result = await db.agentRun.updateMany({ where: { id: runId, status: "RUNNING", workerId, claimGeneration: generation }, data });
  if (result.count !== 1) throw new StaleClaimError();
}

export async function claimRun(job: Job<AgentRunJobData>): Promise<void> {
  const { runId } = AgentRunJobSchema.parse(job.data);
  const now = new Date();
  const claimed = await db.agentRun.updateMany({
    where: {
      id: runId,
      OR: [
        { status: "QUEUED" },
        { status: "RUNNING", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } }] }
      ]
    },
    data: { status: "RUNNING", workerId, startedAt: now, heartbeatAt: now, attempt: { increment: 1 }, claimGeneration: { increment: 1 } }
  });
  if (claimed.count !== 1) return;

  const run = await db.agentRun.findUnique({
    where: { id: runId },
    include: {
      userMessage: true,
      conversation: { include: { messages: { orderBy: { createdAt: "asc" }, include: { regenerationChildren: { select: { id: true } } } } } }
    }
  });
  if (!run) return;
  const generation = run.claimGeneration;
  const controller = new AbortController();
  activeRuns.set(runId, controller);
  const onJobAbort = () => controller.abort();
  job.signal.addEventListener("abort", onJobAbort, { once: true });
  const heartbeat = setInterval(() => {
    void updateClaimedRun(runId, generation, { heartbeatAt: new Date() }).catch(() => controller.abort());
  }, 5_000);
  const cancellationPoll = setInterval(() => {
    void db.agentRun.findUnique({ where: { id: runId }, select: { cancelRequested: true, claimGeneration: true } })
      .then((current) => {
        if (current?.claimGeneration !== generation || current.cancelRequested) controller.abort();
      })
      .catch(() => undefined);
  }, 1_000);

  try {
    await recordAgentRunEvent(runId, "run.started", { workerId, attempt: run.attempt, claimGeneration: generation }, { workerId, generation });
    if (run.cancelRequested) {
      await updateClaimedRun(runId, generation, { status: "CANCELLED", completedAt: new Date(), workerId: null, heartbeatAt: null });
      return;
    }
    const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
    if (!role?.enabled || !role.modelName) throw new Error("Choose a primary Ollama model in Setup before starting a conversation.");
    const modelName = role.modelName;
    await updateClaimedRun(runId, generation, { modelName });
    const capabilities = await ollama.inspectModel(modelName).then((info) => info.capabilities).catch((): string[] => []);
    const history = visibleBranch(run.conversation.messages, run.regeneratesFromId).map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt
    }));
    const onEvent = async (type: string, data: Record<string, unknown>) => {
      if (job.signal.aborted || controller.signal.aborted) return;
      await recordAgentRunEvent(runId, type, data, { workerId, generation });
    };
    const result = await runAgentTurn({
      runId,
      conversationId: run.conversationId,
      modelName,
      toolsEnabled: capabilities.includes("tools"),
      userMessage: run.userMessage.content,
      history,
      client: ollama,
      signal: controller.signal,
      onEvent
    });

    if (job.signal.aborted) return;
    const completedAt = new Date();
    const outcome = await db.$transaction(async (tx) => {
      const current = await tx.agentRun.findUnique({ where: { id: runId }, select: { cancelRequested: true } });
      if (!current) throw new StaleClaimError();
      if (current.cancelRequested) {
        const changed = await tx.agentRun.updateMany({ where: { id: runId, status: "RUNNING", workerId, claimGeneration: generation }, data: { status: "CANCELLED", completedAt, workerId: null, heartbeatAt: null } });
        if (changed.count !== 1) throw new StaleClaimError();
        return "CANCELLED" as const;
      }
      await tx.message.create({ data: { conversationId: run.conversationId, role: "ASSISTANT", content: result.content, modelName, regeneratesMessageId: run.regeneratesFromId ?? null } });
      const changed = await tx.agentRun.updateMany({
        where: { id: runId, status: "RUNNING", workerId, claimGeneration: generation },
        data: { status: "COMPLETED", completedAt, error: null, promptTokens: result.promptTokens, completionTokens: result.completionTokens, workerId: null, heartbeatAt: null }
      });
      if (changed.count !== 1) throw new StaleClaimError();
      await tx.conversation.update({ where: { id: run.conversationId }, data: { updatedAt: completedAt } });
      return "COMPLETED" as const;
    });
    if (outcome === "COMPLETED") {
      await Promise.allSettled([
        proposeConversationMemories({ runId, modelName, userContent: run.userMessage.content, assistantContent: result.content, client: ollama, signal: controller.signal, onEvent }),
        summarizeIfNeeded(run.conversationId, modelName)
      ]);
    }
  } catch (error) {
    if (job.signal.aborted || error instanceof StaleClaimError) return;
    const current = await db.agentRun.findUnique({ where: { id: runId }, select: { cancelRequested: true } }).catch(() => null);
    if (current?.cancelRequested) {
      await db.agentRun.updateMany({ where: { id: runId, status: "RUNNING", workerId, claimGeneration: generation }, data: { status: "CANCELLED", completedAt: new Date(), workerId: null, heartbeatAt: null } });
      return;
    }
    const message = error instanceof Error ? error.message : "The agent run failed.";
    await db.agentRun.updateMany({
      where: { id: runId, status: "RUNNING", workerId, claimGeneration: generation },
      data: { status: "QUEUED", error: message.slice(0, 500), workerId: null, heartbeatAt: null, availableAt: new Date() }
    });
    throw error;
  } finally {
    clearInterval(heartbeat);
    clearInterval(cancellationPoll);
    job.signal.removeEventListener("abort", onJobAbort);
    activeRuns.delete(runId);
  }
}

async function summarizeIfNeeded(conversationId: string, modelName: string): Promise<void> {
  const messages = await db.message.findMany({ where: { conversationId }, orderBy: { createdAt: "asc" }, select: { id: true, role: true, content: true } });
  if (messages.length < SUMMARY_MIN_MESSAGES) return;
  const existing = await db.conversationSummary.findFirst({ where: { conversationId }, orderBy: { createdAt: "desc" } });
  const throughIndex = existing?.throughMessageId ? messages.findIndex((message) => message.id === existing.throughMessageId) : -1;
  if (messages.length - 1 - throughIndex < SUMMARY_MIN_NEW_MESSAGES) return;
  const last = messages.at(-1);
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

async function executeQueuedTask(job: Job<TaskJobData>): Promise<void> {
  const { taskId } = TaskJobSchema.parse(job.data);
  const claim = await claimTask(taskId, workerId);
  if (!claim) return;
  const task = claim.task;
  const claimController = new AbortController();
  const claimHeartbeat = setInterval(() => {
    void heartbeatTask(taskId, claim.generation).catch(() => claimController.abort());
  }, 5_000);
  try {
    const role = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
    if (!role?.enabled || !role.modelName) throw new Error("Assign a tool-capable primary model in Setup before creating tasks.");
    const capabilities = await ollama.inspectModel(role.modelName).then((info) => info.capabilities).catch((): string[] => []);
    if (!capabilities.includes("tools")) throw new Error("The assigned primary model cannot call tools. Choose a tool-capable model in Setup.");

    const linkedHistory: AgentHistoryMessage[] = [];
    if (task.conversationId && task.sourceMessageId) {
      const messages = await db.message.findMany({ where: { conversationId: task.conversationId }, orderBy: { createdAt: "asc" }, include: { regenerationChildren: { select: { id: true } } } });
      const visible = visibleBranch(messages, null);
      const sourceIndex = visible.findIndex((message) => message.id === task.sourceMessageId);
      linkedHistory.push(...(sourceIndex < 0 ? [] : visible.slice(0, sourceIndex + 1)).map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt })));
    }
    await executeTask({
      taskId,
      generation: claim.generation,
      modelName: role.modelName,
      toolsEnabled: true,
      client: ollama,
      jobSignal: job.signal,
      claimSignal: claimController.signal,
      linkedHistory
    });
  } catch (error) {
    if (job.signal.aborted || error instanceof StaleClaimError) return;
    const message = error instanceof Error ? error.message : "Task execution failed.";
    try {
      await withClaim(taskId, claim.generation, async (tx) => {
        await tx.task.update({ where: { id: taskId }, data: { status: "PENDING", error: message.slice(0, 500), workerId: null, heartbeatAt: null } });
        await appendTaskLogInTransaction(tx, taskId, { level: "error", type: "task.retrying", message: message.slice(0, 500) });
        await writeTaskCheckpointInTransaction(tx, taskId, null, { reason: "retryable-error", error: message.slice(0, 500) });
      });
    } catch (fenceError) {
      if (fenceError instanceof StaleClaimError) return;
      throw fenceError;
    }
    throw error;
  } finally {
    clearInterval(claimHeartbeat);
  }
}

async function failAgentRunFromDlq(runId: string, message = "Agent run failed after queue retries were exhausted."): Promise<boolean> {
  const staleBefore = new Date(Date.now() - STALE_RUN_MS);
  const result = await db.agentRun.updateMany({
    where: { id: runId, status: { in: ["QUEUED", "RUNNING"] }, OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: staleBefore } }] },
    data: { status: "FAILED", error: message.slice(0, 500), completedAt: new Date(), workerId: null, heartbeatAt: null }
  });
  return result.count === 1;
}

async function reconcileQueues(boss: Awaited<ReturnType<typeof createBoss>>): Promise<void> {
  const expiredApprovals = await expireApprovals().catch((error) => {
    logger.warn("Approval expiry maintenance failed", { message: error instanceof Error ? error.message : String(error) });
    return 0;
  });
  if (expiredApprovals) logger.info("Expired approvals", { count: expiredApprovals });
  const olderThan = new Date(Date.now() - 30_000);
  const [runs, tasks] = await Promise.all([
    db.agentRun.findMany({
      where: { OR: [{ status: "QUEUED", createdAt: { lt: olderThan } }, { status: "RUNNING", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: new Date(Date.now() - STALE_RUN_MS) } }] }] },
      orderBy: { createdAt: "asc" }, take: 100, select: { id: true }
    }),
    db.task.findMany({ where: { status: "PENDING", createdAt: { lt: olderThan } }, orderBy: { createdAt: "asc" }, take: 100, select: { id: true, priority: true } })
  ]);
  for (const run of runs) {
    const jobId = await enqueueAgentRun(boss, run.id).catch((error) => {
      logger.warn("Could not reconcile agent run", { runId: run.id, message: error instanceof Error ? error.message : String(error) });
      return null;
    });
    if (jobId) await db.agentRun.updateMany({ where: { id: run.id, status: { in: ["QUEUED", "RUNNING"] } }, data: { pgBossJobId: jobId } });
  }
  for (const task of tasks) {
    await enqueueTask(boss, task.id, task.priority).catch((error) => logger.warn("Could not reconcile task", { taskId: task.id, message: error instanceof Error ? error.message : String(error) }));
  }
}

async function main(): Promise<void> {
  logger.info(`Worker starting (id=${workerId})`);
  await db.$connect();
  const boss = await createBoss({ connectionString: env.DATABASE_URL, applicationName: "fuse-worker", schema: "pgboss", max: 5, supervise: true, schedule: true });
  const concurrency = env.FUSE_WORKER_CONCURRENCY;
  await boss.work<AgentRunJobData>(QUEUE_NAMES.agentRun, { localConcurrency: concurrency }, async (jobs) => {
    for (const job of jobs) await claimRun(job);
  });
  await boss.work<TaskJobData>(QUEUE_NAMES.taskExecute, { localConcurrency: concurrency }, async (jobs) => {
    for (const job of jobs) await executeQueuedTask(job);
  });
  await boss.work<AgentRunJobData>(QUEUE_NAMES.agentRunDlq, { localConcurrency: 1 }, async (jobs) => {
    for (const job of jobs) {
      const { runId } = AgentRunJobSchema.parse(job.data);
      await failAgentRunFromDlq(runId);
    }
  });
  await boss.work<TaskJobData>(QUEUE_NAMES.taskExecuteDlq, { localConcurrency: 1 }, async (jobs) => {
    for (const job of jobs) {
      const { taskId } = TaskJobSchema.parse(job.data);
      await failTaskFromDlq(taskId);
    }
  });

  const heartbeat = () => db.workerHeartbeat.upsert({ where: { workerId }, update: { lastSeenAt: new Date(), version: "0.1.0" }, create: { workerId, lastSeenAt: new Date(), version: "0.1.0" } })
    .catch((error) => logger.error("Worker heartbeat failed", { message: error instanceof Error ? error.message : String(error) }));
  await heartbeat();
  const heartbeatTimer = setInterval(() => { void heartbeat(); }, 5_000);
  await reconcileQueues(boss);
  const reconciler = setInterval(() => { void reconcileQueues(boss).catch((error) => logger.error("Queue reconciliation failed", { message: error instanceof Error ? error.message : String(error) })); }, RECONCILE_INTERVAL_MS);
  await shutdownSignal;
  clearInterval(heartbeatTimer);
  clearInterval(reconciler);
  for (const controller of activeRuns.values()) controller.abort();
  await stopBoss(boss);
  await db.$disconnect();
  logger.info("Worker stopped");
}

main().catch((error) => { logger.error("Fatal worker error", { message: error instanceof Error ? error.message : String(error) }); process.exit(1); });
