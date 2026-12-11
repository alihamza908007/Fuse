import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PgBoss } from "pg-boss";
import { db } from "../../packages/database/src";
import { enqueueDueProactivityOccurrences } from "../../apps/worker/src/proactivity-scheduler";

function fakeBoss() {
  const enqueued: Array<{ data: unknown; options?: unknown }> = [];
  const boss = {
    send: async (queue: string, data: unknown, options?: unknown) => {
      enqueued.push({ data, options });
      return `job-${enqueued.length}`;
    }
  };
  return { boss: boss as unknown as PgBoss, enqueued };
}

describe("proactivity schedule tick", () => {
  beforeEach(async () => {
    await db.proactivitySchedule.deleteMany();
    await db.proactivityScheduleOccurrence.deleteMany();
    await db.proactivityReminder.deleteMany();
  });

  afterAll(async () => { await db.$disconnect(); });

  it("records one occurrence per schedule instant and enqueues it once", async () => {
    await db.proactivitySchedule.create({ data: { name: "Daily", cron: "0 12 * * *", enabled: true } });
    const { boss, enqueued } = fakeBoss();
    const now = new Date("2026-12-10T13:00:00.000Z");
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toEqual({ scheduleId: expect.any(String) });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    expect(enqueued.length).toBe(1);
  });

  it("enqueues a due one-time reminder once and marks it COMPLETED", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z") } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toEqual({ reminderId: reminder.id });
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("COMPLETED");
  });

  it("does not enqueue a completed one-time reminder", async () => {
    await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z"), status: "COMPLETED" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued).toEqual([]);
  });

  it("fires a recurring reminder on its cron once per instant", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "RECURRING", recurrence: { cron: "0 12 * * *" } } });
    const { boss, enqueued } = fakeBoss();
    const now = new Date(2026, 11, 10, 13, 0, 0);
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toEqual({ reminderId: reminder.id });
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("ACTIVE");
  });

  it("re-enqueues a pending occurrence exactly once after a restart", async () => {
    const schedule = await db.proactivitySchedule.create({ data: { name: "Paused", cron: "0 12 * * *", enabled: false } });
    const occurrenceKey = `${schedule.id}:2026-12-10T12:00:00.000Z`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: schedule.id, occurrenceKey, status: "PENDING" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toEqual({ scheduleId: schedule.id });
    const occurrence = await db.proactivityScheduleOccurrence.findUniqueOrThrow({ where: { occurrenceKey } });
    expect(occurrence.status).toBe("ENQUEUED");
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
  });
});
