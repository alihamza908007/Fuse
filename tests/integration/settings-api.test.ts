import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { loadEnv } from "../../packages/config/src";
import { db } from "../../packages/database/src";
import { MEMORY_DREAM_SCHEDULE_KEY, PROACTIVITY_QUIET_HOURS_KEY } from "../../packages/memory/src";
import { GET, PATCH } from "../../apps/web/src/app/api/v1/settings/route";
import { GET as getRootsRoute, POST as postRootsRoute } from "../../apps/web/src/app/api/v1/settings/roots/route";
import { sanitizeOllamaEndpoint } from "../../apps/web/src/lib/settings";

const ORIGIN = "http://127.0.0.1:3210";
const QUIET_HOURS = { enabled: true, start: "22:00", end: "07:00" };
const DREAM_SCHEDULE = { enabled: true, intervalHours: 12, lookbackDays: 5, batchLimit: 4 };
const TEST_ROOT_LABEL = "Phase 7 Test";
const createdAuditIds: string[] = [];

function patch(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings`, {
    method: "PATCH",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function postRoot(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings/roots`, {
    method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function captureAudits(): Promise<void> {
  const audits = await db.auditEvent.findMany({
    where: { targetType: "app_setting", targetId: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } },
    select: { id: true }
  });
  for (const audit of audits) {
    if (!createdAuditIds.includes(audit.id)) createdAuditIds.push(audit.id);
  }
}

describe("settings API integration", () => {
  beforeEach(async () => {
    await db.appSetting.deleteMany({ where: { key: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } } });
    await db.auditEvent.deleteMany({ where: { targetType: "app_setting", targetId: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } } });
    await db.approvedRoot.deleteMany({ where: { label: { startsWith: TEST_ROOT_LABEL } } });
    await db.dreamRun.deleteMany();
  });

  afterEach(async () => {
    if (createdAuditIds.length > 0) {
      await db.auditEvent.deleteMany({ where: { id: { in: createdAuditIds } } });
      createdAuditIds.length = 0;
    }
  });

  afterAll(async () => {
    await db.appSetting.deleteMany({ where: { key: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } } });
    await db.approvedRoot.deleteMany({ where: { label: { startsWith: TEST_ROOT_LABEL } } });
    await db.$disconnect();
  });

  it("GET returns defaults, env directories and limits, and approved root metadata", async () => {
    const env = loadEnv();
    const root = await db.approvedRoot.create({
      data: {
        path: `/tmp/${TEST_ROOT_LABEL.replaceAll(" ", "-")}-${Date.now()}-does-not-exist`,
        label: `${TEST_ROOT_LABEL} Root`,
        mode: "READ_ONLY"
      }
    });

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.directories).toEqual({ memory: env.FUSE_MEMORY_DIR, workspace: env.FUSE_WORKSPACE_DIR });
    expect(body.limits).toEqual({
      workerConcurrency: env.FUSE_WORKER_CONCURRENCY,
      maxAgentSteps: env.FUSE_MAX_AGENT_STEPS,
      contextTokenBudget: env.FUSE_CONTEXT_TOKEN_BUDGET,
      artifactRetentionDays: env.FUSE_ARTIFACT_RETENTION_DAYS,
      approvalTtlHours: env.FUSE_APPROVAL_TTL_HOURS,
      webPort: env.FUSE_WEB_PORT,
      dbPort: env.FUSE_DB_PORT,
      ollamaEndpoint: sanitizeOllamaEndpoint(env.OLLAMA_BASE_URL)
    });
    expect(body.limits).not.toHaveProperty("ollamaBaseUrl");
    expect(body.updatedAt).toBeNull();
    expect(body.quietHours).toEqual({ enabled: false, start: "00:00", end: "00:00" });
    expect(body.dreamSchedule).toEqual({ enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
    expect(body.roots).toContainEqual({
      id: root.id,
      path: root.path,
      label: root.label,
      mode: root.mode,
      updatedAt: root.updatedAt.toISOString()
    });
    expect(body.roots.every((item: Record<string, unknown>) => !("exists" in item))).toBe(true);

    const rootsResponse = await getRootsRoute();
    expect(rootsResponse.status).toBe(200);
    const roots = await rootsResponse.json();
    expect(roots).toContainEqual({
      id: root.id,
      path: root.path,
      label: root.label,
      mode: root.mode,
      updatedAt: root.updatedAt.toISOString()
    });
    expect(roots.every((item: Record<string, unknown>) => !("exists" in item))).toBe(true);
  });

  it("POST roots creates a canonical approved root with an audit event and rejects duplicates", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-settings-root-"));
    try {
      const canonical = await fs.realpath(dir);
      const response = await postRootsRoute(postRoot({ path: dir, label: `${TEST_ROOT_LABEL} Created`, mode: "READ_ONLY" }));
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body).toMatchObject({ path: canonical, label: `${TEST_ROOT_LABEL} Created`, mode: "READ_ONLY" });

      const row = await db.approvedRoot.findUnique({ where: { path: canonical } });
      expect(row?.id).toBe(body.id);
      const audits = await db.auditEvent.findMany({
        where: { targetType: "approved_root", targetId: body.id }
      });
      for (const audit of audits) createdAuditIds.push(audit.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actor: "user",
        action: "approved_root_created",
        metadata: { path: canonical, label: `${TEST_ROOT_LABEL} Created`, mode: "READ_ONLY" }
      });

      const duplicate = await postRootsRoute(postRoot({ path: dir, label: `${TEST_ROOT_LABEL} Duplicate`, mode: "READ_WRITE" }));
      expect(duplicate.status).toBe(409);
      expect(await duplicate.json()).toMatchObject({ error: { code: "ROOT_EXISTS" } });
      expect(await db.auditEvent.count({ where: { targetType: "approved_root", targetId: body.id } })).toBe(1);

      const rootsResponse = await getRootsRoute();
      const roots = await rootsResponse.json();
      expect(roots).toContainEqual({
        id: body.id,
        path: canonical,
        label: body.label,
        mode: body.mode,
        updatedAt: body.updatedAt
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("PATCH persists quiet hours and dream schedule with both audit events atomically", async () => {
    const response = await PATCH(patch({ quietHours: QUIET_HOURS, dreamSchedule: DREAM_SCHEDULE }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.quietHours).toEqual(QUIET_HOURS);
    expect(body.dreamSchedule).toEqual(DREAM_SCHEDULE);
    expect(typeof body.updatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(body.updatedAt))).toBe(false);

    const quietRow = await db.appSetting.findUnique({ where: { key: PROACTIVITY_QUIET_HOURS_KEY } });
    const scheduleRow = await db.appSetting.findUnique({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } });
    expect(quietRow?.value).toEqual(QUIET_HOURS);
    expect(scheduleRow?.value).toEqual(DREAM_SCHEDULE);

    const audits = await db.auditEvent.findMany({
      where: { targetType: "app_setting", targetId: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } }
    });
    await captureAudits();
    expect(audits).toHaveLength(2);
    const quietAudit = audits.find((audit) => audit.action === "proactivity_quiet_hours_updated");
    const scheduleAudit = audits.find((audit) => audit.action === "memory_dream_schedule_updated");
    expect(quietAudit).toMatchObject({ actor: "user", targetType: "app_setting", targetId: PROACTIVITY_QUIET_HOURS_KEY, metadata: QUIET_HOURS });
    expect(scheduleAudit).toMatchObject({ actor: "user", targetType: "app_setting", targetId: MEMORY_DREAM_SCHEDULE_KEY, metadata: DREAM_SCHEDULE });
  });

  it("rejects an invalid combined payload without partial writes and still accepts a later valid update", async () => {
    const invalid = await PATCH(patch({ quietHours: QUIET_HOURS, dreamSchedule: { ...DREAM_SCHEDULE, intervalHours: 0 } }));
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ error: { code: "INVALID_SETTINGS" } });
    expect(await db.appSetting.count({ where: { key: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } } })).toBe(0);
    expect(await db.auditEvent.count({ where: { targetType: "app_setting", targetId: { in: [PROACTIVITY_QUIET_HOURS_KEY, MEMORY_DREAM_SCHEDULE_KEY] } } })).toBe(0);

    const followUp = await PATCH(patch({ quietHours: QUIET_HOURS }));
    expect(followUp.status).toBe(200);
    await captureAudits();
    const body = await followUp.json();
    expect(body.quietHours).toEqual(QUIET_HOURS);
    expect(body.dreamSchedule).toEqual({ enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 });
  });

  it("rejects cross-origin mutations without writing", async () => {
    const response = await PATCH(patch({ quietHours: QUIET_HOURS }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(await db.appSetting.count({ where: { key: PROACTIVITY_QUIET_HOURS_KEY } })).toBe(0);
  });
});
