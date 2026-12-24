import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  upsert: vi.fn(),
  auditCreate: vi.fn(),
  dreamFindFirst: vi.fn(),
  appSettingFindMany: vi.fn(),
  listApprovedRoots: vi.fn(),
  getQuietHours: vi.fn(),
  getDreamSchedule: vi.fn()
}));

vi.mock("@fuse/database", () => ({
  db: {
    $transaction: mocks.transaction,
    dreamRun: { findFirst: mocks.dreamFindFirst },
    appSetting: { findMany: mocks.appSettingFindMany }
  },
  listApprovedRoots: mocks.listApprovedRoots
}));

vi.mock("@fuse/memory", async () => {
  const actual = await vi.importActual<typeof import("@fuse/memory")>("@fuse/memory");
  return {
    ...actual,
    PROACTIVITY_QUIET_HOURS_KEY: "proactivity.quietHours",
    MEMORY_DREAM_SCHEDULE_KEY: "memory.dream.schedule",
    getProactivityQuietHours: mocks.getQuietHours,
    getMemoryDreamSchedule: mocks.getDreamSchedule
  };
});

vi.mock("@fuse/config", () => ({
  loadEnv: () => ({
    FUSE_MEMORY_DIR: "/tmp/fuse-memory",
    FUSE_WORKSPACE_DIR: "/tmp/fuse-workspace",
    FUSE_WORKER_CONCURRENCY: 2,
    FUSE_MAX_AGENT_STEPS: 8,
    FUSE_CONTEXT_TOKEN_BUDGET: 8000,
    FUSE_ARTIFACT_RETENTION_DAYS: 30,
    FUSE_APPROVAL_TTL_HOURS: 24,
    FUSE_WEB_PORT: 3210,
    FUSE_DB_PORT: 55432,
    OLLAMA_BASE_URL: "http://user:secret@127.0.0.1:11434/private?token=leak"
  })
}));

import { GET, PATCH } from "./route";

const ORIGIN = "http://127.0.0.1:3210";
const QUIET_HOURS = { enabled: true, start: "22:00", end: "07:00" };
const DREAM_SCHEDULE = { enabled: true, intervalHours: 24, lookbackDays: 7, batchLimit: 5 };

function patchRequest(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings`, {
    method: "PATCH",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("/api/v1/settings", () => {
  beforeEach(() => {
    mocks.transaction.mockReset();
    mocks.upsert.mockReset();
    mocks.auditCreate.mockReset();
    mocks.dreamFindFirst.mockReset();
    mocks.appSettingFindMany.mockReset();
    mocks.listApprovedRoots.mockReset();
    mocks.getQuietHours.mockReset();
    mocks.getDreamSchedule.mockReset();

    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        appSetting: { upsert: mocks.upsert },
        auditEvent: { create: mocks.auditCreate }
      })
    );
    mocks.upsert.mockResolvedValue({});
    mocks.auditCreate.mockResolvedValue({});
    mocks.dreamFindFirst.mockResolvedValue(null);
    mocks.appSettingFindMany.mockResolvedValue([{ updatedAt: new Date("2026-12-21T01:02:03.000Z") }]);
    mocks.listApprovedRoots.mockResolvedValue([
      {
        id: "root-1",
        path: "/data",
        label: "Data",
        mode: "READ_ONLY",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T00:00:00.000Z")
      }
    ]);
    mocks.getQuietHours.mockResolvedValue({ enabled: false, start: "00:00", end: "00:00" });
    mocks.getDreamSchedule.mockResolvedValue({ enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
  });

  it("GET returns the aggregate settings without filesystem probes", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.directories).toEqual({ memory: "/tmp/fuse-memory", workspace: "/tmp/fuse-workspace" });
    expect(body.limits).toEqual({
      workerConcurrency: 2,
      maxAgentSteps: 8,
      contextTokenBudget: 8000,
      artifactRetentionDays: 30,
      approvalTtlHours: 24,
      webPort: 3210,
      dbPort: 55432,
      ollamaEndpoint: "http://127.0.0.1:11434"
    });
    expect(body.limits).not.toHaveProperty("ollamaBaseUrl");
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(JSON.stringify(body)).not.toContain("private");
    expect(JSON.stringify(body)).not.toContain("token");
    expect(body.updatedAt).toBe("2026-12-21T01:02:03.000Z");
    expect(body.roots).toEqual([
      { id: "root-1", path: "/data", label: "Data", mode: "READ_ONLY", updatedAt: "2026-12-21T00:00:00.000Z" }
    ]);
    expect(body.roots[0]).not.toHaveProperty("exists");
    expect(body.quietHours).toEqual({ enabled: false, start: "00:00", end: "00:00" });
    expect(body.dreamSchedule).toEqual({ enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
    expect(body.latestScheduledRun).toBeNull();
    expect(body.activeDreamRun).toBeNull();
  });

  it("GET maps failures to 503 SETTINGS_UNAVAILABLE", async () => {
    mocks.getQuietHours.mockRejectedValueOnce(new Error("database down"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." }
    });
  });

  it("PATCH quiet hours updates only quiet hours and records its audit in the transaction", async () => {
    const response = await PATCH(patchRequest({ quietHours: QUIET_HOURS }));
    expect(response.status).toBe(200);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { key: "proactivity.quietHours" },
      update: { value: QUIET_HOURS },
      create: { key: "proactivity.quietHours", value: QUIET_HOURS }
    });
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: {
        actor: "user",
        action: "proactivity_quiet_hours_updated",
        targetType: "app_setting",
        targetId: "proactivity.quietHours",
        metadata: QUIET_HOURS
      }
    });
  });

  it("PATCH dream schedule updates only the dream schedule and records its audit", async () => {
    const response = await PATCH(patchRequest({ dreamSchedule: DREAM_SCHEDULE }));
    expect(response.status).toBe(200);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { key: "memory.dream.schedule" },
      update: { value: DREAM_SCHEDULE },
      create: { key: "memory.dream.schedule", value: DREAM_SCHEDULE }
    });
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: {
        actor: "user",
        action: "memory_dream_schedule_updated",
        targetType: "app_setting",
        targetId: "memory.dream.schedule",
        metadata: DREAM_SCHEDULE
      }
    });
  });

  it("PATCH both valid settings writes both upserts and both audits in one transaction", async () => {
    const response = await PATCH(patchRequest({ quietHours: QUIET_HOURS, dreamSchedule: DREAM_SCHEDULE }));
    expect(response.status).toBe(200);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.auditCreate).toHaveBeenCalledTimes(2);
    expect(mocks.upsert.mock.calls.map((call) => call[0].where.key)).toEqual([
      "proactivity.quietHours",
      "memory.dream.schedule"
    ]);
  });

  it("rejects one invalid setting without starting the transaction", async () => {
    const response = await PATCH(
      patchRequest({ quietHours: QUIET_HOURS, dreamSchedule: { ...DREAM_SCHEDULE, intervalHours: 0 } })
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: {
        code: "INVALID_SETTINGS",
        message:
          "Quiet hours require enabled, start and end in HH:mm. The dream schedule requires an interval of 1–720 hours, a lookback of 1–31 days and a batch limit of 1–20."
      }
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["empty body", {}],
    ["unknown top-level key", { extra: true }],
    ["partial quiet hours", { quietHours: { enabled: true, start: "22:00" } }],
    ["invalid quiet hours time", { quietHours: { enabled: true, start: "25:00", end: "07:00" } }],
    ["partial dream schedule", { dreamSchedule: { enabled: true, intervalHours: 24, lookbackDays: 7 } }]
  ])("rejects %s with 422 INVALID_SETTINGS", async (_name, body) => {
    const response = await PATCH(patchRequest(body));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_SETTINGS" } });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects cross-origin changes with 403", async () => {
    const response = await PATCH(patchRequest({ quietHours: QUIET_HOURS }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 503 SETTINGS_UNAVAILABLE when the transaction fails", async () => {
    mocks.transaction.mockRejectedValueOnce(new Error("write failed"));
    const response = await PATCH(patchRequest({ quietHours: QUIET_HOURS }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." }
    });
  });

  it("returns 200 with saved values and a warning when post-commit refresh fails", async () => {
    mocks.appSettingFindMany.mockRejectedValueOnce(new Error("read failed"));
    const response = await PATCH(patchRequest({ quietHours: QUIET_HOURS }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      saved: { quietHours: QUIET_HOURS },
      warning: "Settings were saved, but the latest settings could not be reloaded. Refresh before making further changes."
    });
    expect(body.saved).not.toHaveProperty("dreamSchedule");
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
  });
});
