import { loadEnv } from "@fuse/config";
import { db, listApprovedRoots } from "@fuse/database";
import {
  getMemoryDreamSchedule,
  getProactivityQuietHours,
  MEMORY_DREAM_SCHEDULE_KEY,
  PROACTIVITY_QUIET_HOURS_KEY,
  type MemoryDreamSchedule,
  type ProactivityQuietHours
} from "@fuse/memory";

export type SettingsRoot = {
  id: string;
  path: string;
  label: string;
  mode: string;
  updatedAt: string;
};

export type ScheduledDreamRunSummary = {
  id: string;
  status: string;
  summary: string | null;
  error: string | null;
  windowStart: string;
  windowEnd: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export type ActiveDreamRunSummary = {
  id: string;
  status: string;
  trigger: string;
  createdAt: string;
};

export type SettingsResponse = {
  directories: { memory: string; workspace: string };
  limits: {
    workerConcurrency: number;
    maxAgentSteps: number;
    contextTokenBudget: number;
    artifactRetentionDays: number;
    approvalTtlHours: number;
    webPort: number;
    dbPort: number;
    ollamaEndpoint: string;
  };
  roots: SettingsRoot[];
  quietHours: ProactivityQuietHours;
  dreamSchedule: MemoryDreamSchedule;
  latestScheduledRun: ScheduledDreamRunSummary | null;
  activeDreamRun: ActiveDreamRunSummary | null;
  updatedAt: string | null;
};

export function sanitizeOllamaEndpoint(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "Configured endpoint";
    return url.origin;
  } catch {
    return "Configured endpoint";
  }
}

export async function buildApprovedRoots(): Promise<SettingsResponse["roots"]> {
  const records = await listApprovedRoots();
  return records
    .map((record) => ({
      id: record.id,
      path: record.path,
      label: record.label,
      mode: record.mode,
      updatedAt: record.updatedAt.toISOString()
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export async function buildSettingsResponse(): Promise<SettingsResponse> {
  const env = loadEnv();
  const [roots, quietHours, dreamSchedule, latestScheduledRun, activeDreamRun, settingRows] = await Promise.all([
    buildApprovedRoots(),
    getProactivityQuietHours(),
    getMemoryDreamSchedule(),
    db.dreamRun.findFirst({
      where: { trigger: "SCHEDULED" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        summary: true,
        error: true,
        windowStart: true,
        windowEnd: true,
        createdAt: true,
        startedAt: true,
        completedAt: true
      }
    }),
    db.dreamRun.findFirst({
      where: { status: { in: ["QUEUED", "RUNNING"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, trigger: true, createdAt: true }
    }),
    db.appSetting.findMany({
      where: { key: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } },
      select: { updatedAt: true }
    })
  ]);
  const latestSettingUpdate = settingRows.reduce<Date | null>(
    (latest, row) => (latest === null || row.updatedAt > latest ? row.updatedAt : latest),
    null
  );

  return {
    directories: {
      memory: env.FUSE_MEMORY_DIR,
      workspace: env.FUSE_WORKSPACE_DIR
    },
    limits: {
      workerConcurrency: env.FUSE_WORKER_CONCURRENCY,
      maxAgentSteps: env.FUSE_MAX_AGENT_STEPS,
      contextTokenBudget: env.FUSE_CONTEXT_TOKEN_BUDGET,
      artifactRetentionDays: env.FUSE_ARTIFACT_RETENTION_DAYS,
      approvalTtlHours: env.FUSE_APPROVAL_TTL_HOURS,
      webPort: env.FUSE_WEB_PORT,
      dbPort: env.FUSE_DB_PORT,
      ollamaEndpoint: sanitizeOllamaEndpoint(env.OLLAMA_BASE_URL)
    },
    roots,
    quietHours,
    dreamSchedule,
    latestScheduledRun: latestScheduledRun
      ? {
          id: latestScheduledRun.id,
          status: latestScheduledRun.status,
          summary: latestScheduledRun.summary,
          error: latestScheduledRun.error,
          windowStart: latestScheduledRun.windowStart.toISOString(),
          windowEnd: latestScheduledRun.windowEnd.toISOString(),
          createdAt: latestScheduledRun.createdAt.toISOString(),
          startedAt: latestScheduledRun.startedAt?.toISOString() ?? null,
          completedAt: latestScheduledRun.completedAt?.toISOString() ?? null
        }
      : null,
    activeDreamRun: activeDreamRun
      ? {
          id: activeDreamRun.id,
          status: activeDreamRun.status,
          trigger: activeDreamRun.trigger,
          createdAt: activeDreamRun.createdAt.toISOString()
        }
      : null,
    updatedAt: latestSettingUpdate ? latestSettingUpdate.toISOString() : null
  };
}
