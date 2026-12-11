import type { PgBoss } from "pg-boss";
import { QUEUE_NAMES } from "@fuse/queue";
import { db } from "@fuse/database";
import type { ProactivityJobData } from "@fuse/contracts";
import { parseCron, type CronFields } from "@fuse/contracts";

export interface ProactivitySchedulerDeps {
  now?: Date;
}

const MINUTE_MS = 60_000;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

function minuteFloor(value: Date): Date {
  return new Date(Math.floor(value.getTime() / MINUTE_MS) * MINUTE_MS);
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

/**
 * Standard 5-field cron matching in system-local time. When both day-of-month
 * and day-of-week are restricted, standard cron fires if either matches.
 */
export function cronMatchesFields(fields: CronFields, date: Date): boolean {
  if (fields.minute.length > 0 && !fields.minute.includes(date.getMinutes())) return false;
  if (fields.hour.length > 0 && !fields.hour.includes(date.getHours())) return false;
  if (fields.month && !fields.month.includes(date.getMonth() + 1)) return false;
  if (fields.dom && fields.dow) {
    if (!fields.dom.includes(date.getDate()) && !fields.dow.includes(date.getDay())) return false;
  } else {
    if (fields.dom && !fields.dom.includes(date.getDate())) return false;
    if (fields.dow && !fields.dow.includes(date.getDay())) return false;
  }
  return true;
}

export function cronMatches(cron: string, date: Date): boolean {
  const fields = parseCron(cron);
  return fields ? cronMatchesFields(fields, date) : false;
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

/** Records an occurrence once. Returns true when the row was newly created. */
async function recordOccurrence(scheduleId: string, occurrenceKey: string): Promise<boolean> {
  try {
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId, occurrenceKey, status: "PENDING" } });
    return true;
  } catch (error) {
    if (isUniqueConstraintError(error)) return false;
    throw error;
  }
}

/**
 * Enqueues a recorded occurrence once. On failure the row stays PENDING so the
 * next pass retries it; the stable singleton key keeps delivery idempotent.
 */
async function enqueueOccurrence(boss: PgBoss, occurrenceKey: string, payload: ProactivityJobData): Promise<boolean> {
  try {
    await boss.send(QUEUE_NAMES.proactivity, payload, { singletonKey: occurrenceKey });
    await db.proactivityScheduleOccurrence.updateMany({ where: { occurrenceKey }, data: { status: "ENQUEUED" } });
    return true;
  } catch {
    return false;
  }
}

async function existingKeys(scheduleId: string, since: Date): Promise<Set<string>> {
  const rows = await db.proactivityScheduleOccurrence.findMany({
    where: { scheduleId, createdAt: { gte: since } },
    select: { occurrenceKey: true }
  });
  return new Set(rows.map((row) => row.occurrenceKey));
}

/**
 * The most recent matching minute in the window that has not been recorded.
 * Catch-up is deliberately single-shot: a re-enabled schedule or a worker
 * outage fires once on return instead of replaying history into rule actions.
 */
function latestUnseenMatch(fields: CronFields, start: Date, now: Date, seen: Set<string>, prefix: string): Date | null {
  for (let time = now; time >= start; time = new Date(time.getTime() - MINUTE_MS)) {
    if (!cronMatchesFields(fields, time)) continue;
    if (seen.has(`${prefix}:${time.toISOString()}`)) return null;
    return time;
  }
  return null;
}

/**
 * Enqueues due work for the next scheduler pass:
 * - pending occurrences left behind by a crash are re-enqueued once if their
 *   schedule/reminder is still active (otherwise marked SKIPPED);
 * - one-time reminders whose dueAt has passed are recorded, marked COMPLETED and enqueued once;
 * - recurring reminders and schedules fire once for the latest missed minute.
 * Occurrence keys are stable (`scheduleId:utcMinute` / `reminder:<id>:utcMinute`),
 * so re-runs, overlapping ticks and worker restarts are no-ops.
 */
export async function enqueueDueProactivityOccurrences(boss: PgBoss, deps?: ProactivitySchedulerDeps): Promise<{ occurrences: number; reminders: number }> {
  const now = minuteFloor(deps?.now ?? new Date());
  // Open interval (now - 24h, now]: the exact 24h-ago minute is excluded so
  // adjacent ticks agree on the window.
  const windowStart = new Date(now.getTime() - LOOKBACK_MS + MINUTE_MS);
  let occurrences = 0;
  let reminders = 0;

  // Crash recovery: pending occurrence rows recorded but never enqueued.
  const pending = await db.proactivityScheduleOccurrence.findMany({ where: { status: "PENDING" } });
  for (const occurrence of pending) {
    const reminderId = reminderIdFromOccurrence(occurrence.scheduleId);
    let payload: ProactivityJobData;
    if (reminderId) {
      const reminder = await db.proactivityReminder.findUnique({ where: { id: reminderId }, select: { kind: true, status: true } });
      // A completed ONE_TIME reminder still recovers its recorded occurrence;
      // recurring reminders must still be active, and dismissed ones are skipped.
      const recoverable = reminder !== null &&
        (reminder.kind === "ONE_TIME" ? reminder.status !== "DISMISSED" : reminder.status === "ACTIVE");
      if (!recoverable) {
        await db.proactivityScheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: "SKIPPED" } });
        continue;
      }
      payload = { reminderId, occurrenceKey: occurrence.occurrenceKey };
    } else {
      const schedule = await db.proactivitySchedule.findUnique({ where: { id: occurrence.scheduleId }, select: { enabled: true } });
      if (!schedule?.enabled) {
        await db.proactivityScheduleOccurrence.update({ where: { id: occurrence.id }, data: { status: "SKIPPED" } });
        continue;
      }
      payload = { scheduleId: occurrence.scheduleId, occurrenceKey: occurrence.occurrenceKey };
    }
    await enqueueOccurrence(boss, occurrence.occurrenceKey, payload);
  }

  const dueReminders = await db.proactivityReminder.findMany({
    where: { kind: "ONE_TIME", status: "ACTIVE", dueAt: { lte: now } }
  });
  for (const reminder of dueReminders) {
    const dueAt = reminder.dueAt ?? now;
    const occurrenceKey = `reminder:${reminder.id}:${dueAt.toISOString()}`;
    if (await recordOccurrence(`reminder:${reminder.id}`, occurrenceKey)) {
      await db.proactivityReminder.updateMany({ where: { id: reminder.id, status: "ACTIVE" }, data: { status: "COMPLETED" } });
      reminders += 1;
      await enqueueOccurrence(boss, occurrenceKey, { reminderId: reminder.id, occurrenceKey });
    } else {
      // The occurrence was recorded but completion was interrupted; reconcile
      // instead of re-enqueueing on every pass.
      await db.proactivityReminder.updateMany({ where: { id: reminder.id, status: "ACTIVE" }, data: { status: "COMPLETED" } });
    }
  }

  const recurringReminders = await db.proactivityReminder.findMany({ where: { kind: "RECURRING", status: "ACTIVE" } });
  for (const reminder of recurringReminders) {
    const fields = recurringCron(reminder.recurrence);
    const parsed = fields ? parseCron(fields) : null;
    if (!parsed) continue;
    const createdFloor = minuteFloor(reminder.createdAt);
    const start = createdFloor > windowStart ? createdFloor : windowStart;
    const prefix = `reminder:${reminder.id}`;
    const seen = await existingKeys(prefix, start);
    const time = latestUnseenMatch(parsed, start, now, seen, prefix);
    if (!time) continue;
    const occurrenceKey = `${prefix}:${time.toISOString()}`;
    if (await recordOccurrence(prefix, occurrenceKey)) {
      reminders += 1;
      await enqueueOccurrence(boss, occurrenceKey, { reminderId: reminder.id, occurrenceKey });
    }
  }

  const schedules = await db.proactivitySchedule.findMany({ where: { enabled: true } });
  for (const schedule of schedules) {
    const parsed = parseCron(schedule.cron);
    if (!parsed) continue;
    const createdFloor = minuteFloor(schedule.createdAt);
    const start = createdFloor > windowStart ? createdFloor : windowStart;
    const seen = await existingKeys(schedule.id, start);
    const time = latestUnseenMatch(parsed, start, now, seen, schedule.id);
    if (!time) continue;
    const occurrenceKey = `${schedule.id}:${time.toISOString()}`;
    if (await recordOccurrence(schedule.id, occurrenceKey)) {
      occurrences += 1;
      await enqueueOccurrence(boss, occurrenceKey, { scheduleId: schedule.id, occurrenceKey });
    }
  }

  return { occurrences, reminders };
}
