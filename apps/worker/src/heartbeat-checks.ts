import { db } from "@fuse/database";

export interface ProactivityHeartbeatResult {
  findings: number;
  resolved: number;
}

interface FindingInput {
  condition: string;
  sourceType: string;
  sourceId: string;
  message: string;
}

/**
 * Records a heartbeat finding for (condition, sourceType, sourceId) only once.
 * Repeated heartbeat runs with the same condition+source are no-ops.
 */
async function ensureFinding(input: FindingInput): Promise<void> {
  const existing = await db.proactivityFinding.findFirst({
    where: { condition: input.condition, sourceType: input.sourceType, sourceId: input.sourceId }
  });
  if (existing) return;
  await db.proactivityFinding.create({
    data: {
      condition: input.condition,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      message: input.message,
      state: "OPEN"
    }
  });
}

/**
 * Cheap heartbeat checks: failed tasks, due reminders, pending non-expired
 * approvals and system events that are still PENDING/PROCESSING.
 */
export async function runProactivityHeartbeat(): Promise<ProactivityHeartbeatResult> {
  const now = new Date();

  const failedTasks = await db.task.findMany({ where: { status: "FAILED" } });
  for (const task of failedTasks) {
    await ensureFinding({ condition: "task_failed", sourceType: "TASK", sourceId: task.id, message: `Task ${task.id} has status FAILED.` });
  }

  const dueReminders = await db.proactivityReminder.findMany({ where: { status: "ACTIVE", dueAt: { lte: now } } });
  for (const reminder of dueReminders) {
    await ensureFinding({ condition: "reminder_due", sourceType: "REMINDER", sourceId: reminder.id, message: `Reminder ${reminder.id} is due.` });
  }

  const pendingApprovals = await db.approval.findMany({
    where: { status: "PENDING", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }
  });
  for (const approval of pendingApprovals) {
    await ensureFinding({ condition: "approval_pending", sourceType: "APPROVAL", sourceId: approval.id, message: `Approval ${approval.id} is pending and not expired.` });
  }

  const unprocessedEvents = await db.systemEvent.findMany({ where: { status: { in: ["PENDING", "PROCESSING"] } } });
  for (const event of unprocessedEvents) {
    await ensureFinding({ condition: "system_event_unprocessed", sourceType: "SYSTEM_EVENT", sourceId: event.id, message: `System event ${event.id} is unprocessed (status ${event.status}).` });
  }

  const open = await db.proactivityFinding.count({ where: { state: "OPEN" } });
  const resolved = await db.proactivityFinding.count({ where: { state: "RESOLVED" } });
  return { findings: open, resolved };
}
