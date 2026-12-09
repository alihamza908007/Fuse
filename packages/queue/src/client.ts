import { PgBoss } from "pg-boss";
import { AgentRunJobSchema, TaskJobSchema } from "@fuse/contracts";
import { createLogger } from "@fuse/observability";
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

export async function createQueues(boss: PgBoss): Promise<void> {
  // pg-boss validates a queue's deadLetter target during createQueue(), so
  // create the destination queues before the queues that point to them.
  const names = [
    QUEUE_NAMES.agentRunDlq,
    QUEUE_NAMES.taskExecuteDlq,
    QUEUE_NAMES.agentRun,
    QUEUE_NAMES.taskExecute
  ] as const;
  for (const name of names) {
    await boss.createQueue(name, QUEUE_OPTIONS[name]);
  }
}

export async function createBoss(options: BossOptions): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: options.schema ?? "pgboss",
    application_name: options.applicationName,
    max: options.max,
    supervise: options.supervise,
    schedule: options.schedule,
    useListenNotify: true
  });
  boss.on("error", (error: unknown) => {
    logger.error("pg-boss error", { message: error instanceof Error ? error.message : String(error) });
  });
  await boss.start();
  await createQueues(boss);
  return boss;
}

export async function enqueueAgentRun(boss: PgBoss, runId: string): Promise<string | null> {
  const data = AgentRunJobSchema.parse({ runId });
  return boss.send(QUEUE_NAMES.agentRun, data, { singletonKey: data.runId });
}

export async function enqueueTask(boss: PgBoss, taskId: string, priority = 0): Promise<string | null> {
  const data = TaskJobSchema.parse({ taskId });
  return boss.send(QUEUE_NAMES.taskExecute, data, { singletonKey: data.taskId, priority });
}

export async function stopBoss(boss: PgBoss, timeoutMs = 10_000): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      boss.stop({ graceful: true, timeout: timeoutMs }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`pg-boss shutdown exceeded ${timeoutMs}ms`)), timeoutMs);
      })
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

