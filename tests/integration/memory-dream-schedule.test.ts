import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import {
  DEFAULT_MEMORY_DREAM_SCHEDULE,
  MEMORY_DREAM_SCHEDULE_KEY,
  getMemoryDreamSchedule,
  setMemoryDreamSchedule
} from "../../packages/memory/src";
import { reconcileDreamRuns, scheduleDueDreamRun } from "../../apps/worker/src/dream-scheduler";
import { failMemoryDreamFromDlq, handleMemoryDream } from "../../apps/worker/src/dream-handler";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const proposedContent = "---\nid: scheduled_preference\ntype: preference\ntitle: Scheduled Preference\ntags: []\nimportance: 0.8\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Scheduled Preference\nI prefer TypeScript for FUSE.\n";

function dreamDependencies(chat?: () => Promise<string>) {
  return {
    getMemoryModel: async () => "local-memory-model",
    loadSources: async () => ({ dailyNotes: [], activity: [{ sourcePath: "conversation/scheduled-1", text: "I prefer TypeScript for FUSE." }] }),
    chat: chat ?? (async () => JSON.stringify({
      summary: "A durable preference was identified.",
      proposals: [{
        operation: "CREATE",
        targetPath: "memory/preferences/scheduled.md",
        proposedContent,
        rationale: "The user stated a stable preference.",
        evidence: [{ sourcePath: "conversation/scheduled-1", quote: "I prefer TypeScript for FUSE." }],
        confidence: 0.9
      }]
    }))
  };
}

function job(dreamRunId: string) {
  return { data: { dreamRunId }, signal: new AbortController().signal } as never;
}

async function createRun(status: "QUEUED" | "RUNNING" | "FAILED" | "COMPLETED", extra: Record<string, unknown> = {}) {
  return db.dreamRun.create({
    data: {
      trigger: "SCHEDULED",
      status,
      windowStart: new Date("2026-12-04T00:00:00.000Z"),
      windowEnd: NOW,
      ...extra
    }
  });
}

describe("memory dream scheduling", () => {
  let memoryRoot = "";
  const enqueued: string[] = [];

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-schedule-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    enqueued.length = 0;
    await db.memoryVersion.deleteMany();
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.memoryDocument.deleteMany();
    await db.dreamRun.deleteMany();
    await db.appSetting.deleteMany({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("defaults to disabled scheduling when no setting exists", async () => {
    expect(await getMemoryDreamSchedule()).toEqual(DEFAULT_MEMORY_DREAM_SCHEDULE);
    expect(DEFAULT_MEMORY_DREAM_SCHEDULE.enabled).toBe(false);
  });

  it("validates and persists schedule settings", async () => {
    const saved = await setMemoryDreamSchedule({ enabled: true, intervalHours: 12, lookbackDays: 3, batchLimit: 2 });
    expect(saved).toEqual({ enabled: true, intervalHours: 12, lookbackDays: 3, batchLimit: 2 });
    expect(await getMemoryDreamSchedule()).toEqual(saved);
    await expect(setMemoryDreamSchedule({ enabled: true, intervalHours: 0, lookbackDays: 3, batchLimit: 2 })).rejects.toThrow();
  });

  it("does not create a scheduled run when scheduling is disabled", async () => {
    const result = await scheduleDueDreamRun({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });
    expect(result).toMatchObject({ created: false, reason: "disabled" });
    expect(await db.dreamRun.count()).toBe(0);
    expect(enqueued).toEqual([]);
  });

  it("creates and enqueues a due scheduled run", async () => {
    await setMemoryDreamSchedule({ enabled: true, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
    const result = await scheduleDueDreamRun({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });
    expect(result.created).toBe(true);
    const run = await db.dreamRun.findFirstOrThrow();
    expect(run).toMatchObject({ trigger: "SCHEDULED", status: "QUEUED" });
    expect(run.windowStart.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(run.windowEnd.toISOString()).toBe(NOW.toISOString());
    expect(enqueued).toEqual([run.id]);
  });

  it("does not create a run before the interval elapses", async () => {
    await setMemoryDreamSchedule({ enabled: true, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
    await createRun("COMPLETED", { createdAt: new Date(NOW.getTime() - 60 * 60_000) });
    const result = await scheduleDueDreamRun({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });
    expect(result).toMatchObject({ created: false, reason: "not-due" });
    expect(await db.dreamRun.count()).toBe(1);
  });

  it("does not start a scheduled run while another run is active", async () => {
    await setMemoryDreamSchedule({ enabled: true, intervalHours: 1, lookbackDays: 7, batchLimit: 5 });
    await createRun("RUNNING", { startedAt: NOW });
    const result = await scheduleDueDreamRun({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });
    expect(result).toMatchObject({ created: false, reason: "active-run" });
    expect(await db.dreamRun.count()).toBe(1);
  });

  it("fails stale running runs and re-enqueues queued runs", async () => {
    const stale = await createRun("RUNNING", { startedAt: new Date(NOW.getTime() - 31 * 60_000) });
    const queued = await createRun("QUEUED", { createdAt: new Date(NOW.getTime() - 2 * 60_000) });
    const result = await reconcileDreamRuns({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });
    expect(result).toMatchObject({ failed: 1, enqueued: 1 });
    const failedRun = await db.dreamRun.findUniqueOrThrow({ where: { id: stale.id } });
    expect(failedRun.status).toBe("FAILED");
    expect(failedRun.error).toContain("stopped before it finished");
    expect(enqueued).toEqual([queued.id]);
  });

  it("runs a queued job, writes pending proposals and ignores duplicate delivery", async () => {
    const run = await createRun("QUEUED");
    await handleMemoryDream(job(run.id), { memoryRoot, dependencies: dreamDependencies() });
    const completed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(completed.status).toBe("COMPLETED");
    const proposal = await db.memoryProposal.findFirstOrThrow({ where: { dreamRunId: run.id } });
    expect(proposal).toMatchObject({ status: "PENDING", operation: "CREATE", targetPath: "memory/preferences/scheduled.md" });
    expect(await fs.stat(path.join(memoryRoot, proposal.targetPath)).then(() => true).catch(() => false)).toBe(false);

    await handleMemoryDream(job(run.id), { memoryRoot, dependencies: dreamDependencies() });
    expect(await db.memoryProposal.count({ where: { dreamRunId: run.id } })).toBe(1);
  });

  it("retries a failed run by resetting it to queued", async () => {
    const run = await createRun("FAILED", { error: "transient failure" });
    await handleMemoryDream(job(run.id), { memoryRoot, dependencies: dreamDependencies() });
    const completed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(completed).toMatchObject({ status: "COMPLETED", error: null });
  });

  it("records a failure and lets the queue retry", async () => {
    const run = await createRun("QUEUED");
    await expect(handleMemoryDream(job(run.id), {
      memoryRoot,
      dependencies: dreamDependencies(async () => { throw new Error("model unavailable"); })
    })).rejects.toThrow(/model unavailable/);
    const failed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failed).toMatchObject({ status: "FAILED", error: "model unavailable" });
  });

  it("fails an active run when its job reaches the dead-letter queue", async () => {
    const run = await createRun("RUNNING", { startedAt: NOW });
    await failMemoryDreamFromDlq(run.id, "retries exhausted");
    const failed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failed).toMatchObject({ status: "FAILED", error: "retries exhausted" });
  });
});

describe("memory dream scheduling safety", () => {
  let memoryRoot = "";
  const enqueued: string[] = [];

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-scheduling-safety-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    enqueued.length = 0;
    await db.memoryVersion.deleteMany();
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.memoryDocument.deleteMany();
    await db.dreamRun.deleteMany();
    await db.appSetting.deleteMany({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("uses a stable active key so two workers cannot schedule duplicate runs", async () => {
    await setMemoryDreamSchedule({ enabled: true, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
    await createRun("COMPLETED", { trigger: "MANUAL", activeKey: "scheduled", createdAt: new Date(NOW.getTime() - 48 * 3_600_000) });

    const result = await scheduleDueDreamRun({ enqueue: async (id) => { enqueued.push(id); }, now: NOW });

    expect(result).toMatchObject({ created: false, reason: "duplicate" });
    expect(enqueued).toEqual([]);
  });

  it("does not start a run when the job was cancelled before delivery", async () => {
    const run = await createRun("QUEUED");
    const controller = new AbortController();
    controller.abort();
    await handleMemoryDream({ data: { dreamRunId: run.id }, signal: controller.signal } as never, { memoryRoot, dependencies: dreamDependencies() });
    expect((await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("QUEUED");
  });

  it("aborts a run when the job signal fires during source loading", async () => {
    const run = await createRun("QUEUED");
    const controller = new AbortController();
    const deps = dreamDependencies();
    await expect(handleMemoryDream({ data: { dreamRunId: run.id }, signal: controller.signal } as never, {
      memoryRoot,
      dependencies: {
        ...deps,
        loadSources: async () => {
          controller.abort();
          return { dailyNotes: [], activity: [{ sourcePath: "conversation/aborted", text: "I prefer TypeScript for FUSE." }] };
        }
      }
    })).rejects.toThrow(/cancel/i);
    const failed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toMatch(/cancel/i);
  });
});
