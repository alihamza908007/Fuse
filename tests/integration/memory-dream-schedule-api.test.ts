import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { MEMORY_DREAM_SCHEDULE_KEY } from "../../packages/memory/src";
import { GET as getScheduleRoute, PUT as setScheduleRoute } from "../../apps/web/src/app/api/v1/memory/dream/schedule/route";

const ORIGIN = "http://127.0.0.1:3210";

function put(body: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}/api/v1/memory/dream/schedule`, {
    method: "PUT",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

const valid = { enabled: true, intervalHours: 24, lookbackDays: 7, batchLimit: 5 };

describe("memory dream schedule API", () => {
  beforeEach(async () => {
    await db.appSetting.deleteMany({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } });
    await db.auditEvent.deleteMany({ where: { targetType: "app_setting", targetId: MEMORY_DREAM_SCHEDULE_KEY } });
    await db.dreamRun.deleteMany();
  });

  afterAll(async () => {
    await db.appSetting.deleteMany({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } });
    await db.auditEvent.deleteMany({ where: { targetType: "app_setting", targetId: MEMORY_DREAM_SCHEDULE_KEY } });
    await db.dreamRun.deleteMany();
    await db.$disconnect();
  });

  it("returns disabled defaults and the latest scheduled run", async () => {
    const run = await db.dreamRun.create({
      data: { trigger: "SCHEDULED", status: "COMPLETED", windowStart: new Date("2026-12-04T00:00:00.000Z"), windowEnd: new Date("2026-12-10T00:00:00.000Z"), summary: "Done" }
    });
    const response = await getScheduleRoute();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      schedule: { enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 },
      latestScheduledRun: { id: run.id, status: "COMPLETED" }
    });
  });

  it("rejects cross-origin changes", async () => {
    const response = await setScheduleRoute(put(valid, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await db.appSetting.count({ where: { key: MEMORY_DREAM_SCHEDULE_KEY } })).toBe(0);
  });

  it("rejects invalid settings", async () => {
    const response = await setScheduleRoute(put({ ...valid, intervalHours: 0 }));
    expect(response.status).toBe(422);
    const unknown = await setScheduleRoute(put({ ...valid, extra: true }));
    expect(unknown.status).toBe(422);
  });

  it("persists validated settings", async () => {
    const response = await setScheduleRoute(put(valid));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ schedule: valid });
    const read = await getScheduleRoute();
    expect(await read.json()).toMatchObject({ schedule: valid });
  });
});
