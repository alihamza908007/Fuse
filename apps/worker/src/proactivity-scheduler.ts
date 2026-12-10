import type { PgBoss } from "pg-boss";
import { QUEUE_NAMES } from "@fuse/queue";
import { db } from "@fuse/database";
import { parseCron } from "@fuse/contracts";

export interface ProactivitySchedulerDeps {
  now?: Date;
}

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

/**
 * Enqueues due work for the next scheduler pass:
 * - one-time reminders whose dueAt has passed (they are then marked COMPLETED);
 * - schedule occurrences in the window [now - 24h, now] that have not been recorded yet.
 * Occurrence keys are stable (`scheduleId:utcInstant`), so re-runs are no-ops.
 */
export async function enqueueDueProactivityOccurrences(boss: PgBoss, deps?: ProactivitySchedulerDeps): Promise<{ occurrences: number; reminders: number }> {
  const now = deps?.now ?? new Date();
  let occurrences = 0;
  let reminders = 0;

  const dueReminders = await db.proactivityReminder.findMany({
    where: { kind: "ONE_TIME", status: "ACTIVE", dueAt: { lte: now } }
  });
  for (const reminder of dueReminders) {
    await db.proactivityReminder.update({ where: { id: reminder.id }, data: { status: "COMPLETED" } });
    await boss.send(QUEUE_NAMES.proactivity, { reminderId: reminder.id }, { singletonKey: `reminder:${reminder.id}` });
    reminders += 1;
  }

  const schedules = await db.proactivitySchedule.findMany({ where: { enabled: true } });
  for (const schedule of schedules) {
    const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    for (let time = new Date(start.getTime()); time <= now; time = new Date(time.getTime() + 60 * 1000)) {
      if (!cronMatches(schedule.cron, time)) continue;
      const occurrenceKey = `${schedule.id}:${time.toISOString()}`;
      const existing = await db.proactivityScheduleOccurrence.findUnique({ where: { occurrenceKey } });
      if (existing) continue;
      await db.proactivityScheduleOccurrence.create({ data: { scheduleId: schedule.id, occurrenceKey, status: "PENDING" } });
      await boss.send(QUEUE_NAMES.proactivity, { scheduleId: schedule.id }, { singletonKey: occurrenceKey });
      occurrences += 1;
    }
  }

  return { occurrences, reminders };
}
