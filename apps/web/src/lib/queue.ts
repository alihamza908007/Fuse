import { createBoss, enqueueAgentRun, enqueueTask } from "@fuse/queue";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";

type WebBoss = Awaited<ReturnType<typeof createBoss>>;
const globalQueue = globalThis as typeof globalThis & { fuseWebBoss?: Promise<WebBoss> };

export async function getWebBoss(): Promise<WebBoss> {
  if (!globalQueue.fuseWebBoss) {
    const env = loadEnv();
    globalQueue.fuseWebBoss = createBoss({
      connectionString: env.DATABASE_URL,
      applicationName: "fuse-web",
      schema: "pgboss",
      max: 3,
      supervise: false,
      schedule: false
    }).catch((error) => {
      delete globalQueue.fuseWebBoss;
      throw error;
    });
  }
  return globalQueue.fuseWebBoss;
}

export async function enqueueAgentRunFromWeb(runId: string): Promise<string | null> {
  const boss = await getWebBoss();
  const jobId = await enqueueAgentRun(boss, runId);
  if (jobId) await db.agentRun.updateMany({ where: { id: runId, status: "QUEUED" }, data: { pgBossJobId: jobId } });
  return jobId;
}

export async function enqueueTaskFromWeb(taskId: string, priority = 0): Promise<string | null> {
  const boss = await getWebBoss();
  return enqueueTask(boss, taskId, priority);
}
