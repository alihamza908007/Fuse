import type { PgBoss } from "pg-boss";
import { QUEUE_NAMES } from "@fuse/queue";
import { db } from "@fuse/database";
import { parseCron } from "@fuse/contracts";

export interface ProactivitySchedulerDeps {
  now?: Date;
}

const LOOKBACK_MS = 24 * 60 * 60 * 1000;

function cronMatches(cron: string, date: Date): boolean {
  const fields = parseCron(cron);
  if (!fields) return false;
  if (fields.minute.length > 0 && !fields.minute.includes(date.getMinutes())) return false;
  if (fields.hour.length > 0 && !fields.hour.includes(date.getHours())) return false;
  if (fields.dom && !fields.dom.includes(date.getDate())) return false;
  if (fields.month && !fields.month.includes(date.getMonth() + 1)) return false;
  if (fields.dow && !fields.dow.includes(date.getDay())) return false;
  return true;
}

function recurringCron(recurrence: unknown): string | null {
  if (typeof recurrence === "string") return recurrence;
  if (typeof recurrence === "object" && recurrence !== null && !Array.isArray(recurrence)) {
    const cron = (recurrence as { cron?: unknown }).cron;
    if (typeof cron === "string") return cron;
  }
  return null;
}

function reminderIdFromOccurrence(scheduleId: string): string | null {
  return scheduleId.startsWith("reminder:") ? scheduleId.slice("reminder:".length) : null;
}

/**
 * Records an occurrence once (unique occurrenceKey) and enqueues it once.
 * Returns true when the occurrence was new and enqueued in this pass.
 */
async function recordAndEnqueue(boss: PgBoss, scheduleId: string, occurrenceKey: string, payload: { scheduleId: string } | { reminderId: string }): Promise<boolean> {
  const existing = await db.proactivityScheduleOccurrence.findUnique({ where: { occurrenceKey } });
  if (existing) return false;
  await db.proactivityScheduleOccurrence.create({ data: { scheduleId, occurrenceKey, status: "PENDING" } });
  await boss.send(QUEUE_NAMES.proactivity, payload, { singletonKey: occurrenceKey });
  await db.proactivityScheduleOccurrence.update({ where: { occurrenceKey }, data: { status: "ENQUEUED" } });
  return true;
}

/**
 * Enqueues due work for the next scheduler pass:
 * - pending occurrences left behind by a crash are re-enqueued exactly once;
 * - one-time reminders whose dueAt has passed are enqueued once and marked COMPLETED;
 * - recurring reminders fire on their cron (system-local) once per UTC instant;
 * - schedule occurrences in [now - 24h, now] not recorded yet are recorded then enqueued.
 * Occurrence keys are stable (`scheduleId:utcInstant` / `reminder:<id>:utcInstant`),
 * so re-runs and worker restarts are no-ops.
 */
export async function enqueueDueProactivityOccurrences(boss: PgBoss, deps?: ProactivitySchedulerDeps): Promise<{ occurrences: number; reminders: number }> {
  const now = deps?.now ?? new Date();
  const windowStart = new Date(now.getTime() - LOOKBACK_MS);
  let occurrences = 0;
  let reminders = 0;

  // Crash recovery: pending occurrence rows were recorded but never enqueued.
  const pending = await db.proactivityScheduleOccurrence.findMany({ where: { status: "PENDING" } });
  for (const occurrence of pending) {
    const reminderId = reminderIdFromOccurrence(occurrence.scheduleId);
    const payload = reminderId ? { reminderId } : { scheduleId: occurrence.scheduleId };
    await boss.send(QUEUE_NAMES.proactivity, payload, { singletonKey: occurrence.occurrenceKey });
    await db.proactivityScheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: "ENQUEUED" } });
    if (reminderId) reminders += 1;
    else occurrences += 1;
  }

  const dueReminders = await db.proactivityReminder.findMany({
    where: { kind: "ONE_TIME", status: "ACTIVE", dueAt: { lte: now } }
  });
  for (const reminder of dueReminders) {
    const dueAt = reminder.dueAt ?? now;
    const occurrenceKey = `reminder:${reminder.id}:${dueAt.toISOString()}`;
    if (await recordAndEnqueue(boss, `reminder:${reminder.id}`, occurrenceKey, { reminderId: reminder.id })) {
      await db.proactivityReminder.update({ where: { id: reminder.id }, data: { status: "COMPLETED" } });
      reminders += 1;
    }
  }

  const recurringReminders = await db.proactivityReminder.findMany({ where: { kind: "RECURRING", status: "ACTIVE" } });
  for (const reminder of recurringReminders) {
    const cron = recurringCron(reminder.recurrence);
    if (!cron) continue;
    for (let time = new Date(windowStart.getTime()); time <= now; time = new Date(time.getTime() + 60_000)) {
      if (!cronMatches(cron, time)) continue;
      const occurrenceKey = `reminder:${reminder.id}:${time.toISOString()}`;
      if (await recordAndEnqueue(boss, `reminder:${reminder.id}`, occurrenceKey, { reminderId: reminder.id })) {
        reminders += 1;
      }
    }
  }

  const schedules = await db.proactivitySchedule.findMany({ where: { enabled: true } });
  for (const schedule of schedules) {
    for (let time = new Date(windowStart.getTime()); time <= now; time = new Date(time.getTime() + 60_000)) {
      if (!cronMatches(schedule.cron, time)) continue;
      const occurrenceKey = `${schedule.id}:${time.toISOString()}`;
      if (await recordAndEnqueue(boss, schedule.id, occurrenceKey, { scheduleId: schedule.id })) {
        occurrences += 1;
      }
    }
  }

  return { occurrences, reminders };
}
