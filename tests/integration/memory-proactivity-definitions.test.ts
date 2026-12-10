import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { parseCron } from "../../packages/contracts/src/cron";
import { ProactivityScheduleSchema } from "../../packages/contracts/src/proactivity";
import { GET as getSchedules, PUT as putSchedule } from "../../apps/web/src/app/api/v1/proactivity/schedules/route";
import { GET as getReminders, POST as postReminder, PUT as putReminder } from "../../apps/web/src/app/api/v1/proactivity/reminders/route";
import { GET as getStanding, PUT as putStanding } from "../../apps/web/src/app/api/v1/proactivity/standing-instructions/route";
import { GET as getSystemEvents } from "../../apps/web/src/app/api/v1/proactivity/system-events/route";
import { GET as getNotifications } from "../../apps/web/src/app/api/v1/proactivity/notifications/route";
import { GET as getRules } from "../../apps/web/src/app/api/v1/proactivity/rules/route";

const ORIGIN = "http://127.0.0.1:3210";

function requestFor(url: string, init?: RequestInit) {
  return new Request(`${ORIGIN}${url}`, {
    ...init,
    headers: { origin: ORIGIN, host: "127.0.0.1:3210", ...(init?.headers ?? {}) }
  });
}

function put(url: string, body: unknown, origin = ORIGIN) {
  return new Request(`${ORIGIN}${url}`, {
    method: "PUT",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("memory proactivity definitions", () => {
  beforeEach(async () => {
    await db.proactivitySchedule.deleteMany();
    await db.proactivityReminder.deleteMany();
    await db.systemEvent.deleteMany();
    await db.proactivityNotification.deleteMany();
    await db.automationRule.deleteMany();
    await db.standingInstruction.deleteMany();
  });

  afterAll(async () => { await db.$disconnect(); });

  it("exposes an empty list for each collection", async () => {
    expect((await getSchedules()).status).toBe(200);
    expect(await (await getSchedules()).json()).toEqual([]);
    expect(await (await getReminders()).json()).toEqual([]);
    expect(await (await getSystemEvents()).json()).toEqual([]);
    expect(await (await getNotifications()).json()).toEqual([]);
    expect(await (await getRules()).json()).toEqual([]);
  });

  it("creates and lists a schedule", async () => {
    const response = await putSchedule(put("/api/v1/proactivity/schedules", { name: "Nightly", cron: "0 2 * * *", enabled: true }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.schedule).toMatchObject({ name: "Nightly", cron: "0 2 * * *", enabled: true });
    const list = await getSchedules();
    expect((await list.json()).length).toBe(1);
  });

  it("rejects cross-origin schedule changes", async () => {
    const response = await putSchedule(put("/api/v1/proactivity/schedules", { name: "X", cron: "0 2 * * *", enabled: true }, "http://evil.example"));
    expect(response.status).toBe(403);
  });

  it("rejects malformed schedule payloads", async () => {
    const badCron = await putSchedule(put("/api/v1/proactivity/schedules", { name: "X", cron: "not a cron" }));
    expect(badCron.status).toBe(422);
    const missing = await putSchedule(put("/api/v1/proactivity/schedules", { cron: "0 2 * * *" }));
    expect(missing.status).toBe(422);
  });

  it("creates a one-time reminder and completing it marks COMPLETED", async () => {
    const response = await postReminder(requestFor("/api/v1/proactivity/reminders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "ONE_TIME", dueAt: "2026-12-10T00:00:00.000Z" })
    }));
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.reminder).toMatchObject({ kind: "ONE_TIME", status: "ACTIVE" });
    const update = await putReminder(put("/api/v1/proactivity/reminders", { id: created.reminder.id, status: "COMPLETED" }));
    expect(update.status).toBe(200);
    const list = await getReminders();
    expect((await list.json()).find((row: { id: string }) => row.id === created.reminder.id)).toMatchObject({ status: "COMPLETED" });
  });

  it("writes the canonical standing-instructions file", async () => {
    const memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-proactivity-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    const content = "---\nid: standing\ntype: standing_instructions\ntitle: Standing\ntags: []\nimportance: 0.5\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Standing\nBe kind.\n";
    const response = await putStanding(put("/api/v1/proactivity/standing-instructions", { content }));
    expect(response.status).toBe(200);
    const written = await fs.readFile(path.join(memoryRoot, "instructions/standing-instructions.md"), "utf8");
    expect(written).toBe(content);
    vi.unstubAllEnvs();
  });

  it("parses valid crons and rejects invalid ones", () => {
    expect(parseCron("0 2 * * *")).toMatchObject({ minute: [0], hour: [2] });
    expect(parseCron("bad")).toBeNull();
  });

  it("validates proactivity contract schemas", () => {
    expect(ProactivityScheduleSchema.safeParse({ name: "X" }).success).toBe(false);
  });
});
