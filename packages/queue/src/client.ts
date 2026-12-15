import { PgBoss } from "pg-boss";
import { createLogger } from "@fuse/observability";
import { AgentRunJobSchema, MemoryDreamJobSchema, TaskJobSchema, ExtensionsJobSchema } from "@fuse/contracts";
import { QUEUE_NAMES } from "./names";
import { QUEUE_OPTIONS } from "./config";

const logger = createLogger("queue");

export interface BossOptions {
  connectionString: string;
  applicationName: string;
  schema?: string;
  max?: number;
  supervise?: boolean;
  schedule?: boolean;
}

type PgBossConstructorOptions = ConstructorParameters<typeof PgBoss>[0];

export async function createBoss(options: BossOptions): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: options.schema ?? "pgboss",
    application_name: options.applicationName,
    max: options.max,
    supervise: options.supervise,
    schedule: options.schedule,
    useListenNotify: true
  } as PgBossConstructorOptions);
  boss.on("error", (error: Error) => logger.error("pg-boss error", { message: error.message }));
  await boss.start();
  await createQueues(boss);
  return boss;
}

export async function createQueues(boss: PgBoss): Promise<void> {
  // Dead-letter queues are created first so queues can safely reference them.
  const names = Object.values(QUEUE_NAMES);
  const ordered = [...names.filter((name) => name.endsWith("-dlq")), ...names.filter((name) => !name.endsWith("-dlq"))];
  for (const name of ordered) {
    const options = QUEUE_OPTIONS[name];
    if (options) await boss.createQueue(name, options as never);
  }
}

export async function enqueueTask(boss: PgBoss, taskId: string, priority = 0): Promise<string | null> {
  TaskJobSchema.parse({ taskId });
  return boss.send(QUEUE_NAMES.taskExecute, { taskId }, { singletonKey: taskId, priority });
}

export async function enqueueAgentRun(boss: PgBoss, runId: string): Promise<string | null> {
  AgentRunJobSchema.parse({ runId });
  return boss.send(QUEUE_NAMES.agentRun, { runId }, { singletonKey: runId });
}

export async function enqueueMemoryDream(boss: PgBoss, dreamRunId: string): Promise<string | null> {
  MemoryDreamJobSchema.parse({ dreamRunId });
  return boss.send(QUEUE_NAMES.memoryDream, { dreamRunId }, { singletonKey: dreamRunId });
}

export async function enqueueExtensionsJob(boss: PgBoss, data: unknown): Promise<string | null> {
  ExtensionsJobSchema.parse(data);
  const payload = data as Record<string, unknown>;
  return boss.send(QUEUE_NAMES.extensions, payload, { singletonKey: JSON.stringify(payload) });
}

export async function stopBoss(boss: PgBoss): Promise<void> {
  try {
    await boss.stop({ graceful: true, timeout: 10_000 });
  } catch (error) {
    logger.warn("pg-boss stop timed out", { message: error instanceof Error ? error.message : "unknown" });
  }
}
