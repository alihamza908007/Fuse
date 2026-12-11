import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PgBoss } from "pg-boss";
import { db } from "../../packages/database/src";
import { enqueueDueProactivityOccurrences } from "../../apps/worker/src/proactivity-scheduler";

function fakeBoss(options: { failSend?: boolean } = {}) {
  const enqueued: Array<{ data: unknown; options?: unknown }> = [];
  const boss = {
    send: async (queue: string, data: unknown, sendOptions?: unknown) => {
      if (options.failSend) throw new Error("queue unavailable");
      enqueued.push({ data, options: sendOptions });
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
    await db.proactivitySchedule.create({ data: { name: "Daily", cron: "0 12 * * *", enabled: true, createdAt: new Date(2026, 11, 9) } });
    const { boss, enqueued } = fakeBoss();
    const now = new Date(2026, 11, 10, 13, 0, 0);
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toMatchObject({ scheduleId: expect.any(String), occurrenceKey: expect.any(String) });
    expect(enqueued[0]?.options).toMatchObject({ singletonKey: (enqueued[0]?.data as { occurrenceKey: string }).occurrenceKey });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    expect(enqueued.length).toBe(1);
  });

  it("keys the same cron minute identically across ticks seconds apart", async () => {
    await db.proactivitySchedule.create({ data: { name: "Daily", cron: "0 12 * * *", enabled: true, createdAt: new Date(2026, 11, 9) } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date(2026, 11, 10, 12, 0, 30) });
    await enqueueDueProactivityOccurrences(boss, { now: new Date(2026, 11, 10, 12, 1, 31) });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    expect(enqueued.length).toBe(1);
  });

  it("catches up a backlogged schedule exactly once", async () => {
    const now = new Date(2026, 11, 10, 13, 0, 0);
    await db.proactivitySchedule.create({ data: { name: "Every minute", cron: "* * * * *", enabled: true, createdAt: new Date(2026, 11, 10, 12, 58, 0) } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(await db.proactivityScheduleOccurrence.count()).toBe(1);
    expect(enqueued.length).toBe(1);
    const occurrence = await db.proactivityScheduleOccurrence.findFirstOrThrow();
    expect(occurrence.occurrenceKey).toBe(`${occurrence.scheduleId}:${new Date(2026, 11, 10, 13, 0, 0).toISOString()}`);
  });

  it("matches day-of-month or day-of-week like standard cron", async () => {
    // 2026-12-07 is a Monday but not the 1st; standard cron fires when either field matches.
    await db.proactivitySchedule.create({ data: { name: "First or Monday", cron: "0 0 1 * 1", enabled: true, createdAt: new Date(2026, 11, 6) } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date(2026, 11, 7, 0, 0, 30) });
    expect(enqueued.length).toBe(1);
  });

  it("enqueues a due one-time reminder once and marks it COMPLETED", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z") } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toMatchObject({ reminderId: reminder.id, occurrenceKey: expect.any(String) });
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("COMPLETED");
  });

  it("marks a one-time reminder COMPLETED even when the enqueue fails", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z") } });
    const failing = fakeBoss({ failSend: true });
    await enqueueDueProactivityOccurrences(failing.boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("COMPLETED");
    const occurrence = await db.proactivityScheduleOccurrence.findFirstOrThrow({ where: { scheduleId: `reminder:${reminder.id}` } });
    expect(occurrence.status).toBe("PENDING");

    const recovered = fakeBoss();
    await enqueueDueProactivityOccurrences(recovered.boss, { now: new Date("2026-12-10T13:05:00.000Z") });
    expect(recovered.enqueued.length).toBe(1);
    expect((await db.proactivityScheduleOccurrence.findFirstOrThrow({ where: { scheduleId: `reminder:${reminder.id}` } })).status).toBe("ENQUEUED");
  });

  it("reconciles a recorded-but-active one-time reminder without re-enqueueing", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z") } });
    const occurrenceKey = `reminder:${reminder.id}:2026-12-10T00:00:00.000Z`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: `reminder:${reminder.id}`, occurrenceKey, status: "ENQUEUED" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued).toEqual([]);
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("COMPLETED");
  });

  it("does not enqueue a completed one-time reminder", async () => {
    await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-12-10T00:00:00.000Z"), status: "COMPLETED" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued).toEqual([]);
  });

  it("fires a recurring reminder on its cron once per instant", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "RECURRING", recurrence: { cron: "0 12 * * *" }, createdAt: new Date(2026, 11, 9) } });
    const { boss, enqueued } = fakeBoss();
    const now = new Date(2026, 11, 10, 13, 0, 0);
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toMatchObject({ reminderId: reminder.id, occurrenceKey: expect.any(String) });
    await enqueueDueProactivityOccurrences(boss, { now });
    expect(enqueued.length).toBe(1);
    expect((await db.proactivityReminder.findUniqueOrThrow({ where: { id: reminder.id } })).status).toBe("ACTIVE");
  });

  it("re-enqueues a pending occurrence exactly once after a restart", async () => {
    const schedule = await db.proactivitySchedule.create({ data: { name: "Active", cron: "0 12 * * *", enabled: true, createdAt: new Date(2026, 11, 9) } });
    const occurrenceKey = `${schedule.id}:${new Date(2026, 11, 10, 12, 0, 0).toISOString()}`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: schedule.id, occurrenceKey, status: "PENDING" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.data).toEqual({ scheduleId: schedule.id, occurrenceKey });
    const occurrence = await db.proactivityScheduleOccurrence.findUniqueOrThrow({ where: { occurrenceKey } });
    expect(occurrence.status).toBe("ENQUEUED");
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued.length).toBe(1);
  });

  it("skips a pending occurrence whose schedule is disabled", async () => {
    const schedule = await db.proactivitySchedule.create({ data: { name: "Paused", cron: "0 12 * * *", enabled: false } });
    const occurrenceKey = `${schedule.id}:2026-12-10T12:00:00.000Z`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: schedule.id, occurrenceKey, status: "PENDING" } });
    const { boss, enqueued } = fakeBoss();
    await enqueueDueProactivityOccurrences(boss, { now: new Date("2026-12-10T13:00:00.000Z") });
    expect(enqueued).toEqual([]);
    expect((await db.proactivityScheduleOccurrence.findUniqueOrThrow({ where: { occurrenceKey } })).status).toBe("SKIPPED");
  });
});
