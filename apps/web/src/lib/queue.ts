import { loadEnv } from "@fuse/config";
import { createBoss, type PgBoss } from "@fuse/queue";

const globalForBoss = globalThis as unknown as { fuseWebBoss?: Promise<PgBoss> };

/**
 * Lazily starts a web-side pg-boss instance for enqueueing work. It does not
 * supervise or run scheduled jobs; the worker owns processing.
 */
export function getBoss(): Promise<PgBoss> {
  if (!globalForBoss.fuseWebBoss) {
    const env = loadEnv();
    globalForBoss.fuseWebBoss = createBoss({
      connectionString: env.DATABASE_URL,
      applicationName: "fuse-web",
      supervise: false,
      schedule: false
    });
  }
  return globalForBoss.fuseWebBoss;
}
