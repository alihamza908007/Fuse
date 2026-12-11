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

function findingKey(condition: string, sourceType: string, sourceId: string): string {
  return `${condition}|${sourceType}|${sourceId}`;
}

/**
 * Records a heartbeat finding for (condition, sourceType, sourceId) only once.
 * Repeated runs are no-ops; a previously resolved finding is reopened when the
 * condition returns.
 */
async function ensureFinding(input: FindingInput): Promise<void> {
  await db.proactivityFinding.upsert({
    where: {
      condition_sourceType_sourceId: {
        condition: input.condition,
        sourceType: input.sourceType,
        sourceId: input.sourceId
      }
    },
    update: { state: "OPEN", resolvedAt: null, message: input.message },
    create: {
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
 * approvals and system events that are still PENDING/PROCESSING. Findings whose
 * condition has cleared are marked RESOLVED.
 */
export async function runProactivityHeartbeat(): Promise<ProactivityHeartbeatResult> {
  const now = new Date();
  const active = new Set<string>();
  const track = async (input: FindingInput): Promise<void> => {
    active.add(findingKey(input.condition, input.sourceType, input.sourceId));
    await ensureFinding(input);
  };

  const failedTasks = await db.task.findMany({ where: { status: "FAILED" } });
  for (const task of failedTasks) {
    await track({ condition: "task_failed", sourceType: "TASK", sourceId: task.id, message: `Task ${task.id} has status FAILED.` });
  }

  const dueReminders = await db.proactivityReminder.findMany({ where: { kind: "ONE_TIME", status: "ACTIVE", dueAt: { lte: now } } });
  for (const reminder of dueReminders) {
    await track({ condition: "reminder_due", sourceType: "REMINDER", sourceId: reminder.id, message: `Reminder ${reminder.id} is due.` });
  }

  const pendingApprovals = await db.approval.findMany({
    where: { status: "PENDING", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }
  });
  for (const approval of pendingApprovals) {
    await track({ condition: "approval_pending", sourceType: "APPROVAL", sourceId: approval.id, message: `Approval ${approval.id} is pending and not expired.` });
  }

  const unprocessedEvents = await db.systemEvent.findMany({ where: { status: { in: ["PENDING", "PROCESSING"] } } });
  for (const event of unprocessedEvents) {
    await track({ condition: "system_event_unprocessed", sourceType: "SYSTEM_EVENT", sourceId: event.id, message: `System event ${event.id} is unprocessed (status ${event.status}).` });
  }

  const openRows = await db.proactivityFinding.findMany({ where: { state: "OPEN" } });
  for (const row of openRows) {
    if (active.has(findingKey(row.condition, row.sourceType, row.sourceId))) continue;
    await db.proactivityFinding.update({ where: { id: row.id }, data: { state: "RESOLVED", resolvedAt: now } });
  }

  const open = await db.proactivityFinding.count({ where: { state: "OPEN" } });
  const resolved = await db.proactivityFinding.count({ where: { state: "RESOLVED" } });
  return { findings: open, resolved };
}
