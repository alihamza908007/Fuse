import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { createNotification, deliverDueNotifications } from "../../apps/worker/src/notification-delivery";
import { isMacOsAdapterEnabled } from "../../apps/worker/src/mac-osa-adapter";
import { isQuietHoursActive, PROACTIVITY_QUIET_HOURS_KEY, setProactivityQuietHours } from "../../packages/memory/src/schedule";
import { GET as getNotifications, PUT as putNotification } from "../../apps/web/src/app/api/v1/proactivity/notifications/route";
import { GET as getQuietHours, PUT as putQuietHours } from "../../apps/web/src/app/api/v1/proactivity/quiet-hours/route";

const ORIGIN = "http://127.0.0.1:3210";

function putRequest(path: string, body: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}${path}`, {
    method: "PUT",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("proactivity notifications", () => {
  beforeEach(async () => {
    await db.proactivityNotification.deleteMany();
    await db.appSetting.deleteMany();
    await db.auditEvent.deleteMany({ where: { targetType: "app_setting", targetId: PROACTIVITY_QUIET_HOURS_KEY } });
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db.proactivityNotification.deleteMany();
    await db.appSetting.deleteMany({ where: { key: PROACTIVITY_QUIET_HOURS_KEY } });
    await db.auditEvent.deleteMany({ where: { targetType: "app_setting", targetId: PROACTIVITY_QUIET_HOURS_KEY } });
    await db.$disconnect();
  });

  it("dedupes repeated notifications on dedupeKey", async () => {
    const payload = { dedupeKey: "task:123:notify", severity: "WARNING" as const, title: "Retry", message: "The task is retrying." };
    await createNotification(payload, { now: new Date(2026, 11, 10, 12, 0, 0) });
    await createNotification(payload, { now: new Date(2026, 11, 10, 12, 0, 0) });
    const rows = await db.proactivityNotification.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(payload);
  });

  it("stores a notification but suppresses delivery while quiet hours are active", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:456:notify", severity: "INFO" as const, title: "Quiet", message: "Quiet hours." };
    const created = await createNotification(payload, { now: new Date(2026, 11, 10, 2, 0, 0) });
    expect(created.delivered).toEqual({ inApp: false, macos: false });
    const rows = await db.proactivityNotification.findMany({ where: { dedupeKey: payload.dedupeKey } });
    expect(rows).toHaveLength(1);
  });

  it("delivers in-app when quiet hours are not active", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:789:notify", severity: "INFO" as const, title: "Delivered", message: "Delivered." };
    const created = await createNotification(payload, { now: new Date(2026, 11, 10, 12, 0, 0) });
    expect(created.delivered).toMatchObject({ inApp: true, macos: false });
  });

  it("delivers a queued notification once quiet hours end", async () => {
    await setProactivityQuietHours({ enabled: true, start: "22:00", end: "07:00" });
    const payload = { dedupeKey: "task:queued:notify", severity: "INFO" as const, title: "Queued", message: "Queued." };
    await createNotification(payload, { now: new Date(2026, 11, 10, 2, 0, 0) });
    const delivered = await deliverDueNotifications({ now: new Date(2026, 11, 10, 8, 0, 0) });
    expect(delivered).toBe(1);
    const row = await db.proactivityNotification.findUniqueOrThrow({ where: { dedupeKey: payload.dedupeKey } });
    expect(row.delivered).toMatchObject({ inApp: true, macos: false });
  });

  it("handles overnight quiet-hour windows in system-local time", () => {
    const window = { enabled: true, start: "22:00", end: "07:00" };
    expect(isQuietHoursActive(new Date(2026, 11, 10, 23, 30), window)).toBe(true);
    expect(isQuietHoursActive(new Date(2026, 11, 10, 6, 30), window)).toBe(true);
    expect(isQuietHoursActive(new Date(2026, 11, 10, 12, 0), window)).toBe(false);
  });

  it("treats an empty window (start equals end) as always active-hours", () => {
    const window = { enabled: true, start: "08:00", end: "08:00" };
    expect(isQuietHoursActive(new Date(2026, 11, 10, 8, 0), window)).toBe(false);
    expect(isQuietHoursActive(new Date(2026, 11, 10, 20, 0), window)).toBe(false);
  });

  it("keeps the macOS adapter disabled by default and opts in via the environment", () => {
    expect(isMacOsAdapterEnabled()).toBe(false);
    vi.stubEnv("FUSE_MACOS_NOTIFICATIONS", "1");
    expect(isMacOsAdapterEnabled()).toBe(true);
    vi.unstubAllEnvs();
  });

  it("records macOS delivery as false when the native adapter fails", async () => {
    vi.stubEnv("FUSE_MACOS_NOTIFICATIONS", "1");
    const created = await createNotification(
      { dedupeKey: "task:mac:fail", severity: "INFO", title: "Mac", message: "Mac." },
      { now: new Date(2026, 11, 10, 12, 0, 0), notify: async () => { throw new Error("osascript denied"); } }
    );
    expect(created.delivered).toEqual({ inApp: true, macos: false });
    vi.unstubAllEnvs();
  });

  it("records macOS delivery as true when the native adapter succeeds", async () => {
    vi.stubEnv("FUSE_MACOS_NOTIFICATIONS", "1");
    const created = await createNotification(
      { dedupeKey: "task:mac:ok", severity: "INFO", title: "Mac", message: "Mac." },
      { now: new Date(2026, 11, 10, 12, 0, 0), notify: async () => undefined }
    );
    expect(created.delivered).toEqual({ inApp: true, macos: true });
    vi.unstubAllEnvs();
  });

  it("marks a notification read through the API and rejects cross-origin writes", async () => {
    const record = await createNotification(
      { dedupeKey: "task:read:notify", severity: "INFO", title: "Read", message: "Read me." },
      { now: new Date(2026, 11, 10, 12, 0, 0) }
    );
    const response = await putNotification(putRequest("/api/v1/proactivity/notifications", { id: record.id, read: true }));
    expect(response.status).toBe(200);
    expect((await getNotifications()).status).toBe(200);
    const row = await db.proactivityNotification.findUniqueOrThrow({ where: { id: record.id } });
    expect(row.read).toBe(true);
    const denied = await putNotification(putRequest("/api/v1/proactivity/notifications", { id: record.id, read: false }, "http://evil.example"));
    expect(denied.status).toBe(403);
    const missing = await putNotification(putRequest("/api/v1/proactivity/notifications", { id: "missing-id", read: true }));
    expect(missing.status).toBe(404);
  });

  it("configures quiet hours through the origin-protected API", async () => {
    const denied = await putQuietHours(putRequest("/api/v1/proactivity/quiet-hours", { enabled: true, start: "22:00", end: "07:00" }, "http://evil.example"));
    expect(denied.status).toBe(403);
    const saved = await putQuietHours(putRequest("/api/v1/proactivity/quiet-hours", { enabled: true, start: "22:00", end: "07:00" }));
    expect(saved.status).toBe(200);
    const body = await (await getQuietHours()).json();
    expect(body).toMatchObject({ enabled: true, start: "22:00", end: "07:00" });
    const invalid = await putQuietHours(putRequest("/api/v1/proactivity/quiet-hours", { enabled: true, start: "99:99", end: "07:00" }));
    expect(invalid.status).toBe(422);
  });
});
