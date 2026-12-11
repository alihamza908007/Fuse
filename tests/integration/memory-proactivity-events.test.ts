import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import type { Job } from "pg-boss";
import { processSystemEvents } from "../../apps/worker/src/event-engine";
import { handleProactivityJob } from "../../apps/worker/src/proactivity-handler";
import { emitTaskStatusEvent, reconcileTaskStatusEvents } from "../../apps/worker/src/system-events";

async function createEvent(overrides: Partial<{ sourceType: string; sourceId: string; kind: string; status: "PENDING" | "PROCESSING" | "PROCESSED" | "FAILED" }> = {}) {
  return db.systemEvent.create({
    data: { sourceType: "TASK", sourceId: "task-1", kind: "task_failed", ...overrides }
  });
}

function job(data: unknown) {
  return { data } as unknown as Job<{ scheduleId?: string; reminderId?: string; occurrenceKey: string }>;
}

async function createRule(overrides: Partial<{ name: string; action: "IGNORE" | "STORE" | "CREATE_TASK" | "RECOMMEND" | "NOTIFY" | "REQUEST_APPROVAL"; match: unknown; params: unknown; priority: number; enabled: boolean }> = {}) {
  return db.automationRule.create({
    data: { name: "Rule", action: "IGNORE", priority: 0, enabled: true, ...overrides }
  });
}

describe("proactivity event engine", () => {
  beforeEach(async () => {
    await db.proactivityStoredIntent.deleteMany();
    await db.proactivityNotification.deleteMany();
    await db.approval.deleteMany();
    await db.task.deleteMany();
    await db.automationRule.deleteMany();
    await db.systemEvent.deleteMany();
    await db.auditEvent.deleteMany();
    await db.appSetting.deleteMany();
  });

  afterAll(async () => { await db.$disconnect(); });

  it("processes an IGNORE rule and records the matched rule", async () => {
    const event = await createEvent();
    const rule = await createRule({ action: "IGNORE", match: { kind: "task_failed" } });
    const result = await processSystemEvents();
    expect(result).toEqual({ processed: 1, failed: 0 });
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row).toMatchObject({ status: "PROCESSED", action: "IGNORE", matchedRuleId: rule.id });
  });

  it("stores an intent for STORE rules", async () => {
    const event = await createEvent();
    const rule = await createRule({ action: "STORE", match: { kind: "task_failed" } });
    await processSystemEvents();
    const stored = await db.proactivityStoredIntent.findMany();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ ruleId: rule.id, sourceId: event.sourceId, kind: event.kind });
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.status).toBe("PROCESSED");
    expect(row.action).toBe("STORE");
  });

  it("creates a task through the task creation service for CREATE_TASK rules", async () => {
    const event = await createEvent();
    await createRule({ action: "CREATE_TASK", match: { kind: "task_failed" }, params: { instruction: "Retry the failed task" } });
    const calls: string[] = [];
    await processSystemEvents({
      createTask: async (input) => {
        calls.push(input.instruction);
        return db.task.create({ data: { instruction: input.instruction } });
      }
    });
    expect(calls).toEqual(["Retry the failed task"]);
    expect(await db.task.count()).toBe(1);
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.status).toBe("PROCESSED");
    expect(row.action).toBe("CREATE_TASK");
  });

  it("creates a recommendation notification for RECOMMEND rules", async () => {
    const event = await createEvent();
    await createRule({ action: "RECOMMEND" });
    await processSystemEvents();
    const notifications = await db.proactivityNotification.findMany();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ dedupeKey: `${event.id}:recommend`, severity: "INFO" });
  });

  it("creates a warning notification for NOTIFY rules", async () => {
    const event = await createEvent();
    await createRule({ action: "NOTIFY", params: { severity: "WARNING" } });
    await processSystemEvents();
    const notifications = await db.proactivityNotification.findMany();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ dedupeKey: `${event.id}:notify`, severity: "WARNING" });
  });

  it("creates a real auditable approval for REQUEST_APPROVAL rules", async () => {
    const event = await createEvent();
    await createRule({ action: "REQUEST_APPROVAL", params: { reason: "Needs a decision" } });
    await processSystemEvents();
    const approvals = await db.approval.findMany();
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ kind: "ARTIFACT_WRITE", status: "PENDING" });
    const audits = await db.auditEvent.findMany({ where: { targetType: "approval" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "proactivity_approval_requested", targetId: approvals[0]!.id });
  });

  it("marks events PROCESSED with no action and no rule when nothing matches", async () => {
    const event = await createEvent();
    const result = await processSystemEvents();
    expect(result).toEqual({ processed: 1, failed: 0 });
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row).toMatchObject({ status: "PROCESSED", action: null, matchedRuleId: null });
  });

  it("uses the highest-priority matching rule", async () => {
    const event = await createEvent();
    await createRule({ action: "IGNORE", priority: 1 });
    const winner = await createRule({ action: "RECOMMEND", priority: 10 });
    await processSystemEvents();
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.matchedRuleId).toBe(winner.id);
    expect(row.action).toBe("RECOMMEND");
  });

  it("marks an event FAILED when its action throws", async () => {
    const event = await createEvent();
    await createRule({ action: "CREATE_TASK", params: { instruction: "Retry" } });
    const result = await processSystemEvents({
      createTask: async () => { throw new Error("task service unavailable"); }
    });
    expect(result).toEqual({ processed: 0, failed: 1 });
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.status).toBe("FAILED");
  });

  it("does not re-execute an event on a second engine run", async () => {
    await createEvent();
    await createRule({ action: "NOTIFY" });
    await processSystemEvents();
    await processSystemEvents();
    expect(await db.proactivityNotification.count()).toBe(1);
  });

  it("retries a stale PROCESSING event and processes it exactly once", async () => {
    const event = await createEvent({ status: "PROCESSING" });
    await db.systemEvent.update({ where: { id: event.id }, data: { createdAt: new Date("2026-12-10T00:00:00.000Z") } });
    await createRule({ action: "NOTIFY" });
    const result = await processSystemEvents({ now: new Date("2026-12-10T01:00:00.000Z") });
    expect(result).toEqual({ processed: 1, failed: 0 });
    expect(await db.proactivityNotification.count()).toBe(1);
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.status).toBe("PROCESSED");
  });

  it("creates nothing when a CREATE_TASK rule has no tool-capable primary model", async () => {
    await db.modelRole.deleteMany();
    const event = await createEvent();
    await createRule({ action: "CREATE_TASK", params: { instruction: "Retry" } });
    const result = await processSystemEvents();
    expect(result).toEqual({ processed: 0, failed: 1 });
    expect(await db.task.count()).toBe(0);
    const row = await db.systemEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.status).toBe("FAILED");
  });


  it("does not duplicate work when two engine passes overlap", async () => {
    await createEvent();
    await createRule({ action: "NOTIFY" });
    await Promise.all([processSystemEvents(), processSystemEvents()]);
    expect(await db.proactivityNotification.count()).toBe(1);
    const rows = await db.systemEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("PROCESSED");
  });

  it("sets an expiry on engine-created approvals", async () => {
    await createEvent();
    await createRule({ action: "REQUEST_APPROVAL" });
    await processSystemEvents({ now: new Date("2026-12-10T12:00:00.000Z") });
    const approval = await db.approval.findFirstOrThrow();
    expect(approval.expiresAt?.toISOString()).toBe("2026-12-11T12:00:00.000Z");
  });

  it("emits exactly one system event per task status", async () => {
    const task = await db.task.create({ data: { instruction: "do things" } });
    await emitTaskStatusEvent(task.id, "FAILED");
    await emitTaskStatusEvent(task.id, "FAILED");
    const events = await db.systemEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sourceType: "TASK", sourceId: task.id, kind: "task_failed", idempotencyKey: `task:${task.id}:FAILED` });
  });

  it("consumes a schedule job into one system event and processes the occurrence", async () => {
    const schedule = await db.proactivitySchedule.create({ data: { name: "S", cron: "0 12 * * *" } });
    const occurrenceKey = `${schedule.id}:2026-12-10T12:00:00.000Z`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: schedule.id, occurrenceKey } });
    const payload = { scheduleId: schedule.id, occurrenceKey };
    await handleProactivityJob(job(payload));
    await handleProactivityJob(job(payload));
    const events = await db.systemEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sourceType: "SCHEDULE", sourceId: schedule.id, kind: "schedule_fired" });
    const occurrence = await db.proactivityScheduleOccurrence.findUniqueOrThrow({ where: { occurrenceKey } });
    expect(occurrence.status).toBe("PROCESSED");
  });

  it("consumes a reminder job into a titled notification and a system event", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", title: "Stand up", message: "Move for five minutes.", dueAt: new Date("2026-12-10T12:00:00.000Z") } });
    const occurrenceKey = `reminder:${reminder.id}:2026-12-10T12:00:00.000Z`;
    await db.proactivityScheduleOccurrence.create({ data: { scheduleId: `reminder:${reminder.id}`, occurrenceKey } });
    await handleProactivityJob(job({ reminderId: reminder.id, occurrenceKey }));
    const notifications = await db.proactivityNotification.findMany();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ title: "Stand up", message: "Move for five minutes." });
    expect(await db.systemEvent.count()).toBe(1);
  });

  it("reconciles terminal task events missed by the handler", async () => {
    await db.task.create({ data: { instruction: "do things", status: "FAILED", completedAt: new Date() } });
    expect(await reconcileTaskStatusEvents()).toBe(1);
    expect(await reconcileTaskStatusEvents()).toBe(0);
    expect(await db.systemEvent.count()).toBe(1);
  });

  it("does not reprocess events that are already terminal", async () => {
    await createEvent({ status: "PROCESSED" });
    await createEvent({ status: "FAILED" });
    const result = await processSystemEvents();
    expect(result).toEqual({ processed: 0, failed: 0 });
  });
});
