import { hostname } from "node:os";
import { createLogger } from "@fuse/observability";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import { QUEUE_NAMES, createBoss, enqueueMemoryDream, enqueueTask, stopBoss, AgentRunJobSchema, MemoryDreamJobSchema, TaskJobSchema, type AgentRunJobData, type MemoryDreamJobData, type ProactivityJobData, type TaskJobData } from "@fuse/queue";
import { failTaskFromDlq } from "@fuse/tasks";
import { handleExtensionsJob, reconcileMcpAuditIntents, seedBuiltinSkills, shutdownMcpClients } from "@fuse/extensions";
import type { ExtensionsJobData } from "@fuse/contracts";
import { failAgentRunFromDlq, handleAgentRun } from "./run-handler";
import { handleTask } from "./task-handler";
import { failMemoryDreamFromDlq, handleMemoryDream } from "./dream-handler";
import { reconcileDreamRuns, scheduleDueDreamRun } from "./dream-scheduler";
import { runProactivityHeartbeat } from "./heartbeat-checks";
import { processSystemEvents } from "./event-engine";
import { reconcileTaskStatusEvents } from "./system-events";
import { enqueueDueProactivityOccurrences } from "./proactivity-scheduler";
import { failProactivityOccurrenceFromDlq, handleProactivityJob } from "./proactivity-handler";
import { reconcileQueuedWork, runMaintenance } from "./maintenance";
import { createNotification, deliverDueNotifications } from "./notification-delivery";

const logger = createLogger("worker");
const env = loadEnv();
const ollama = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: 120_000 });
const workerId = `${hostname()}-${process.pid}`;
const MAINTENANCE_INTERVAL_MS = 60_000;
let shuttingDown = false;

function dlqMessage(job: unknown): string | undefined {
  if (!job || typeof job !== "object") return undefined;
  for (const value of [(job as { output?: unknown }).output, (job as { sourceOutput?: unknown }).sourceOutput]) {
    if (value && typeof value === "object" && "message" in value && typeof (value as { message?: unknown }).message === "string") {
      return (value as { message: string }).message;
    }
  }
  return undefined;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    shuttingDown = true;
  });
}

async function main(): Promise<void> {
  logger.info(`Worker starting (id=${workerId})`);
  await db.$connect();
  try {
    await seedBuiltinSkills();
  } catch (error) {
    logger.error("Builtin skill seeding failed", { message: error instanceof Error ? error.message : "unknown" });
  }
  try {
    const reconciled = await reconcileMcpAuditIntents();
    if (reconciled > 0) logger.warn("Reconciled crash-orphaned MCP audit intents", { count: reconciled });
  } catch (error) {
    logger.error("MCP audit reconciliation failed", { message: error instanceof Error ? error.message : "unknown" });
  }

  const boss = await createBoss({
    connectionString: env.DATABASE_URL,
    applicationName: "fuse-worker",
    supervise: true,
    schedule: true
  });

  const heartbeat = () =>
    db.workerHeartbeat
      .upsert({
        where: { workerId },
        update: { lastSeenAt: new Date(), version: "0.1.0" },
        create: { workerId, lastSeenAt: new Date(), version: "0.1.0" }
      })
      .catch((error) => logger.error("Worker heartbeat failed", { message: error instanceof Error ? error.message : "Unknown error" }));
  await heartbeat();
  const heartbeatTimer = setInterval(() => {
    void heartbeat();
  }, 5_000);

  const taskDeps = {
    workerId,
    ollama,
    workspaceRoot: env.FUSE_WORKSPACE_DIR,
    retentionDays: env.FUSE_ARTIFACT_RETENTION_DAYS,
    approvalTtlHours: env.FUSE_APPROVAL_TTL_HOURS
  };

  await boss.work<AgentRunJobData>(QUEUE_NAMES.agentRun, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await handleAgentRun(job, { workerId, ollama });
  });
  await boss.work<TaskJobData>(QUEUE_NAMES.taskExecute, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await handleTask(job, taskDeps);
  });
  await boss.work<AgentRunJobData>(QUEUE_NAMES.agentRunDlq, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    const { runId } = AgentRunJobSchema.parse(job.data);
    await failAgentRunFromDlq(runId, dlqMessage(job));
  });
  await boss.work<MemoryDreamJobData>(QUEUE_NAMES.memoryDream, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await handleMemoryDream(job, { memoryRoot: env.FUSE_MEMORY_DIR });
  });
  await boss.work<MemoryDreamJobData>(QUEUE_NAMES.memoryDreamDlq, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    const { dreamRunId } = MemoryDreamJobSchema.parse(job.data);
    await failMemoryDreamFromDlq(dreamRunId, dlqMessage(job));
  });
  await boss.work<TaskJobData>(QUEUE_NAMES.taskExecuteDlq, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    const { taskId } = TaskJobSchema.parse(job.data);
    await failTaskFromDlq(taskId, dlqMessage(job));
  });
  await boss.work<ProactivityJobData>(QUEUE_NAMES.proactivity, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await handleProactivityJob(job);
  });
  await boss.work<ProactivityJobData>(QUEUE_NAMES.proactivityDlq, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await failProactivityOccurrenceFromDlq(job);
  });
  await boss.work<ExtensionsJobData>(QUEUE_NAMES.extensions, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    await handleExtensionsJob(job);
  });
  await boss.work<ExtensionsJobData>(QUEUE_NAMES.extensionsDlq, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    logger.warn("extensions job dead-lettered", { data: job.data });
  });

  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      logger.error(`Worker maintenance step failed: ${name}`, { message: error instanceof Error ? error.message : "Unknown error" });
    }
  };
  const maintain = async () => {
    const dreamEnqueue = (dreamRunId: string) => enqueueMemoryDream(boss, dreamRunId);
    await step("dream-reconcile", () => reconcileDreamRuns({ enqueue: dreamEnqueue }));
    await step("dream-schedule", () => scheduleDueDreamRun({ enqueue: dreamEnqueue }));
    await step("proactivity-schedule", () => enqueueDueProactivityOccurrences(boss));
    await step("proactivity-heartbeat", () => runProactivityHeartbeat());
    await step("queued-work-reconcile", () => reconcileQueuedWork(boss));
    await step("notification-delivery", () => deliverDueNotifications());
    await step("task-event-reconcile", () => reconcileTaskStatusEvents());
    await step("event-engine", () => processSystemEvents({ enqueue: (taskId, priority) => enqueueTask(boss, taskId, priority) }));
    await step("maintenance", () => runMaintenance());
  };
  await maintain();
  const maintenanceTimer = setInterval(() => {
    void maintain();
  }, MAINTENANCE_INTERVAL_MS);

  while (!shuttingDown) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  logger.info("Worker stopping");
  clearInterval(heartbeatTimer);
  clearInterval(maintenanceTimer);
  await stopBoss(boss);
  await shutdownMcpClients();
  await db.$disconnect();
  logger.info("Worker stopped");
}

main().catch((error) => {
  logger.error("Fatal worker error", { message: error instanceof Error ? error.message : "Unknown error" });
  process.exit(1);
});
