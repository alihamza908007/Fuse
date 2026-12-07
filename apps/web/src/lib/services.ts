import { access, stat } from "node:fs/promises";
import { loadEnv } from "@fuse/config";
import { checkDatabase, db, listModelRoles, listRecentAuditEvents } from "@fuse/database";
import { listMemoryFiles } from "@fuse/memory";
import { OllamaClient } from "@fuse/ollama";
import type { HealthStatus, ModelRoleName, SetupState } from "@fuse/contracts";

const startedAt = Date.now();
const env = loadEnv();
const ollama = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL });
const REQUIRED_ROLES: ModelRoleName[] = ["primary", "fast", "memory", "embedding", "vision"];

async function directoryReady(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory(); } catch { return false; }
}

export async function buildSetupState(): Promise<SetupState> {
  const [connection, discovered, roleResult, database, memoryReady, workspaceReady, heartbeat] = await Promise.allSettled([
    ollama.checkConnection(),
    ollama.listModels(),
    listModelRoles(),
    checkDatabase(),
    directoryReady(env.FUSE_MEMORY_DIR),
    directoryReady(env.FUSE_WORKSPACE_DIR),
    db.workerHeartbeat.findFirst({ orderBy: { lastSeenAt: "desc" } })
  ]);
  const models = discovered.status === "fulfilled" ? discovered.value : [];
  const roles = roleResult.status === "fulfilled" ? roleResult.value : [];
  const missingRoles = REQUIRED_ROLES.filter((role) => {
    const selected = roles.find((item) => item.role === role);
    return !selected?.enabled || !selected.modelName;
  });
  const lastSeenAt = heartbeat.status === "fulfilled" ? heartbeat.value?.lastSeenAt : null;
  const workerOnline = Boolean(lastSeenAt && Date.now() - lastSeenAt.getTime() < 15_000);
  return {
    ollamaReachable: connection.status === "fulfilled" && connection.value.status === "ok",
    models,
    roles,
    missingRoles,
    memoryReady: memoryReady.status === "fulfilled" && memoryReady.value,
    workspaceReady: workspaceReady.status === "fulfilled" && workspaceReady.value,
    workerOnline,
    databaseReady: database.status === "fulfilled" && database.value.status === "ok"
  };
}

export async function buildHealthStatus(): Promise<HealthStatus> {
  const [database, connection, memory] = await Promise.allSettled([
    checkDatabase(),
    ollama.checkConnection(),
    directoryReady(env.FUSE_MEMORY_DIR).then(async (ready) => ready ? listMemoryFiles(env.FUSE_MEMORY_DIR) : [])
  ]);
  const state = await buildSetupState();
  const connectionResult = connection.status === "fulfilled" ? connection.value : null;
  const dbResult = database.status === "fulfilled" ? database.value : null;
  const memoryFiles = memory.status === "fulfilled" ? memory.value : [];
  const dbStatus = dbResult?.status ?? "error";
  const ollamaStatus = connectionResult?.status ?? "offline";
  const memoryStatus = memory.status === "fulfilled" && state.memoryReady ? "ok" : "degraded";
  const overall = dbStatus === "ok" && ollamaStatus === "ok" && state.workerOnline && memoryStatus === "ok" ? "ok" : "degraded";
  return {
    status: overall,
    app: { name: "fuse", version: "0.1.0", uptimeSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) },
    database: { status: dbStatus, latencyMs: dbResult?.latencyMs ?? null, ...(dbResult?.message ? { message: dbResult.message } : {}) },
    ollama: { status: ollamaStatus, version: connectionResult?.version ?? null, modelCount: connectionResult?.modelCount ?? 0, latencyMs: connectionResult?.latencyMs ?? null, ...(connectionResult?.message ? { message: connectionResult.message } : {}) },
    worker: { status: state.workerOnline ? "ok" : "offline", lastSeenAt: state.workerOnline ? (await db.workerHeartbeat.findFirst({ orderBy: { lastSeenAt: "desc" }, select: { lastSeenAt: true } }))?.lastSeenAt.toISOString() ?? null : null, ...(!state.workerOnline ? { message: "No recent worker heartbeat." } : {}) },
    memory: { status: memoryStatus, fileCount: memoryFiles.length, ...(!state.memoryReady ? { message: "Memory directory is not initialized." } : {}) },
    checkedAt: new Date().toISOString()
  };
}

export async function buildStatusResponse() {
  const setup = await buildSetupState();
  let memoryFileCount = 0;
  if (setup.memoryReady) {
    try { memoryFileCount = (await listMemoryFiles(env.FUSE_MEMORY_DIR)).length; } catch { /* missing or unreadable directory is an empty degraded state */ }
  }
  const recent = setup.databaseReady ? await listRecentAuditEvents(5).catch(() => []) : [];
  return {
    ...setup,
    memoryFileCount,
    recentAudit: recent.map((event) => ({ id: event.id, action: event.action, targetType: event.targetType, createdAt: event.createdAt.toISOString() }))
  };
}

export async function pathExists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}
