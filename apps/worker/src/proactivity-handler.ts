import type { Job } from "pg-boss";
import { db } from "@fuse/database";
import { ProactivityJobSchema, type ProactivityJobData } from "@fuse/queue";
import { createNotification } from "./notification-delivery";
import { emitSystemEvent } from "./system-events";

/**
 * Consumes a fired schedule occurrence or due reminder. The queue payload
 * carries the stable occurrenceKey, so re-delivery is idempotent: SystemEvents
 * are keyed `occurrence:<occurrenceKey>` and notifications key off the same key.
 */
export async function handleProactivityJob(job: Job<ProactivityJobData>): Promise<void> {
  const data = ProactivityJobSchema.parse(job.data);
  if ("reminderId" in data) {
    const reminder = await db.proactivityReminder.findUnique({
      where: { id: data.reminderId },
      select: { title: true, message: true }
    });
    await createNotification({
      dedupeKey: `${data.occurrenceKey}:reminder`,
      severity: "INFO",
      title: reminder?.title ?? "Reminder",
      message: reminder?.message ?? `Reminder ${data.reminderId} is due.`
    });
    await emitSystemEvent({
      sourceType: "REMINDER",
      sourceId: data.reminderId,
      kind: "reminder_due",
      idempotencyKey: `occurrence:${data.occurrenceKey}`
    });
  } else {
    await emitSystemEvent({
      sourceType: "SCHEDULE",
      sourceId: data.scheduleId,
      kind: "schedule_fired",
      idempotencyKey: `occurrence:${data.occurrenceKey}`
    });
  }
  await db.proactivityScheduleOccurrence.updateMany({
    where: { occurrenceKey: data.occurrenceKey },
    data: { status: "PROCESSED" }
  });
}

/** Marks the occurrence behind a dead-lettered proactivity job as FAILED. */
export async function failProactivityOccurrenceFromDlq(job: { data?: unknown } | undefined): Promise<void> {
  const parsed = ProactivityJobSchema.safeParse(job?.data);
  if (!parsed.success) return;
  await db.proactivityScheduleOccurrence.updateMany({
    where: { occurrenceKey: parsed.data.occurrenceKey },
    data: { status: "FAILED" }
  });
}
