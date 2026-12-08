import * as z from "zod";
import * as os from "node:os";
import * as path from "node:path";

export const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  FUSE_MEMORY_DIR: z.string().min(1).default(path.join(os.homedir(), "Desktop", "Fuse-Memory")),
  FUSE_WORKSPACE_DIR: z.string().min(1).default(path.join(os.homedir(), "Desktop", "Fuse-Workspace")),
  OLLAMA_BASE_URL: z.url({ protocol: /^https?$/ }).default("http://127.0.0.1:11434"),
  FUSE_WEB_PORT: z.coerce.number().int().min(1).max(65535).default(3210),
  FUSE_DB_PORT: z.coerce.number().int().min(1).max(65535).default(55432),
  FUSE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  FUSE_MAX_AGENT_STEPS: z.coerce.number().int().min(1).max(32).default(8),
  FUSE_ARTIFACT_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(30),
  FUSE_APPROVAL_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  FUSE_CONTEXT_TOKEN_BUDGET: z.coerce.number().int().min(2_000).max(32_000).default(8_000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development")
});

export type AppEnv = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}
