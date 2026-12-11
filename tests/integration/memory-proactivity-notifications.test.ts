import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { createNotification, deliverDueNotifications } from "../../apps/worker/src/notification-delivery";
import { isMacOsAdapterEnabled } from "../../apps/worker/src/mac-osa-adapter";
import { isQuietHoursActive, setProactivityQuietHours } from "../../packages/memory/src/schedule";
import { GET as getNotifications, PUT as putNotification } from "../../apps/web/src/app/api/v1/proactivity/notifications/route";

const ORIGIN = "http://127.0.0.1:3210";

function putRequest(body: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}/api/v1/proactivity/notifications`, {
    method: "PUT",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("proactivity notifications", () => {
  beforeEach(async () => {
    await db.proactivityNotification.deleteMany();
    await db.appSetting.deleteMany();
    vi.unstubAllEnvs();
  });

  afterAll(async () => { await db.$disconnect(); });

  it("dedupes repeated notifications on dedupeKey", async () => {
    const payload = { dedupeKey: "task:123:notify", severity: "WARNING" as const, title: "Retry", message: "The task is retrying." };
    await createNotification(payload, { now: new Date("2026-12-10T12:00:00.000Z") });
    await createNotification(payload, { now: new Date("2026-12-10T12:00:00.000Z") });
    const rows = await db.proactivityNotification.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(payload);
  });

  it("stores a notification but suppresses delivery while quiet hours are active", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:456:notify", severity: "INFO" as const, title: "Quiet", message: "Quiet hours." };
    const created = await createNotification(payload, { now: new Date("2026-12-10T02:00:00.000Z") });
    expect(created.delivered).toEqual({ inApp: false, macos: false });
    const rows = await db.proactivityNotification.findMany({ where: { dedupeKey: payload.dedupeKey } });
    expect(rows).toHaveLength(1);
  });

  it("delivers in-app when quiet hours are not active", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:789:notify", severity: "INFO" as const, title: "Delivered", message: "Delivered." };
    const created = await createNotification(payload, { now: new Date("2026-12-10T12:00:00.000Z") });
    expect(created.delivered).toMatchObject({ inApp: true, macos: false });
  });

  it("delivers a queued notification once quiet hours end", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:queued:notify", severity: "INFO" as const, title: "Queued", message: "Queued." };
    await createNotification(payload, { now: new Date("2026-12-10T02:00:00.000Z") });
    const delivered = await deliverDueNotifications({ now: new Date("2026-12-10T08:00:00.000Z") });
    expect(delivered).toBe(1);
    const row = await db.proactivityNotification.findUniqueOrThrow({ where: { dedupeKey: payload.dedupeKey } });
    expect(row.delivered).toMatchObject({ inApp: true, macos: false });
  });

  it("handles overnight quiet-hour windows", () => {
    const window = { enabled: true, start: "22:00", end: "07:00" };
    expect(isQuietHoursActive(new Date("2026-12-10T23:30:00.000Z"), window)).toBe(true);
    expect(isQuietHoursActive(new Date("2026-12-10T06:30:00.000Z"), window)).toBe(true);
    expect(isQuietHoursActive(new Date("2026-12-10T12:00:00.000Z"), window)).toBe(false);
  });

  it("keeps the macOS adapter disabled by default and opts in via the environment", () => {
    expect(isMacOsAdapterEnabled()).toBe(false);
    vi.stubEnv("FUSE_MACOS_NOTIFICATIONS", "1");
    expect(isMacOsAdapterEnabled()).toBe(true);
    vi.unstubAllEnvs();
  });

  it("marks a notification read through the API and rejects cross-origin writes", async () => {
    const record = await createNotification(
      { dedupeKey: "task:read:notify", severity: "INFO", title: "Read", message: "Read me." },
      { now: new Date("2026-12-10T12:00:00.000Z") }
    );
    const response = await putNotification(putRequest({ id: record.id, read: true }));
    expect(response.status).toBe(200);
    expect((await getNotifications()).status).toBe(200);
    const row = await db.proactivityNotification.findUniqueOrThrow({ where: { id: record.id } });
    expect(row.read).toBe(true);
    const denied = await putNotification(putRequest({ id: record.id, read: false }, "http://evil.example"));
    expect(denied.status).toBe(403);
  });
});
