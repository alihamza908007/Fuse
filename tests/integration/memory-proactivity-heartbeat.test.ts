import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { runProactivityHeartbeat } from "../../apps/worker/src/heartbeat-checks";

describe("proactivity heartbeat", () => {
  beforeEach(async () => {
    await db.proactivityFinding.deleteMany();
    await db.systemEvent.deleteMany();
    await db.proactivityReminder.deleteMany();
    await db.approval.deleteMany();
    await db.task.deleteMany();
  });

  afterAll(async () => { await db.$disconnect(); });

  it("creates one OPEN finding for a task with status FAILED", async () => {
    const task = await db.task.create({ data: { instruction: "do things", status: "FAILED" } });
    const result = await runProactivityHeartbeat();
    expect(result).toMatchObject({ findings: expect.any(Number), resolved: expect.any(Number) });
    const rows = await db.proactivityFinding.findMany({ where: { sourceType: "TASK", sourceId: task.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ condition: "task_failed", sourceId: task.id, state: "OPEN" });
  });

  it("creates one finding for a due reminder", async () => {
    const reminder = await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-01-01T00:00:00.000Z") } });
    await runProactivityHeartbeat();
    const rows = await db.proactivityFinding.findMany({ where: { sourceType: "REMINDER", sourceId: reminder.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ condition: "reminder_due", sourceId: reminder.id, state: "OPEN" });
  });

  it("creates one finding for a pending non-expired approval", async () => {
    const approval = await db.approval.create({ data: { kind: "ARTIFACT_WRITE", status: "PENDING", payload: {} } });
    await runProactivityHeartbeat();
    const rows = await db.proactivityFinding.findMany({ where: { sourceType: "APPROVAL", sourceId: approval.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ condition: "approval_pending", sourceId: approval.id, state: "OPEN" });
  });

  it("does not report an expired approval", async () => {
    const approval = await db.approval.create({ data: { kind: "ARTIFACT_WRITE", status: "PENDING", payload: {}, expiresAt: new Date("2026-01-01T00:00:00.000Z") } });
    await runProactivityHeartbeat();
    const rows = await db.proactivityFinding.findMany({ where: { sourceType: "APPROVAL", sourceId: approval.id } });
    expect(rows).toEqual([]);
  });

  it("reports system events in PENDING/PROCESSING but not PROCESSED/FAILED", async () => {
    const s1 = await db.systemEvent.create({ data: { sourceType: "TASK", sourceId: "s1", kind: "k", status: "PENDING" } });
    const s2 = await db.systemEvent.create({ data: { sourceType: "TASK", sourceId: "s2", kind: "k", status: "PROCESSING" } });
    await db.systemEvent.create({ data: { sourceType: "TASK", sourceId: "s3", kind: "k", status: "PROCESSED" } });
    await db.systemEvent.create({ data: { sourceType: "TASK", sourceId: "s4", kind: "k", status: "FAILED" } });
    await runProactivityHeartbeat();
    const pending = await db.proactivityFinding.findMany({ where: { sourceType: "SYSTEM_EVENT" } });
    expect(pending.map((row) => row.sourceId).sort()).toEqual([s1.id, s2.id].sort());
  });

  it("does not report a completed one-time reminder", async () => {
    await db.proactivityReminder.create({ data: { kind: "ONE_TIME", dueAt: new Date("2026-01-01T00:00:00.000Z"), status: "COMPLETED" } });
    await runProactivityHeartbeat();
    const rows = await db.proactivityFinding.findMany();
    expect(rows).toEqual([]);
  });

  it("dedupes findings across repeated heartbeat runs", async () => {
    await db.task.create({ data: { instruction: "do things", status: "FAILED" } });
    await runProactivityHeartbeat();
    await runProactivityHeartbeat();
    const rows = await db.proactivityFinding.findMany();
    expect(rows).toHaveLength(1);
  });

  it("resolves a finding when its condition clears", async () => {
    const task = await db.task.create({ data: { instruction: "do things", status: "FAILED" } });
    await runProactivityHeartbeat();
    expect((await db.proactivityFinding.findFirstOrThrow()).state).toBe("OPEN");
    await db.task.update({ where: { id: task.id }, data: { status: "COMPLETED" } });
    const result = await runProactivityHeartbeat();
    const finding = await db.proactivityFinding.findFirstOrThrow();
    expect(finding.state).toBe("RESOLVED");
    expect(finding.resolvedAt).not.toBeNull();
    expect(result.resolved).toBe(1);
  });

  it("reopens a resolved finding when the condition returns", async () => {
    const task = await db.task.create({ data: { instruction: "do things", status: "FAILED" } });
    await runProactivityHeartbeat();
    await db.task.update({ where: { id: task.id }, data: { status: "COMPLETED" } });
    await runProactivityHeartbeat();
    await db.task.update({ where: { id: task.id }, data: { status: "FAILED" } });
    await runProactivityHeartbeat();
    const findings = await db.proactivityFinding.findMany();
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ state: "OPEN", resolvedAt: null });
  });

  it("does not report a recurring reminder as due just because it has a dueAt", async () => {
    await db.proactivityReminder.create({ data: { kind: "RECURRING", dueAt: new Date("2026-01-01T00:00:00.000Z"), recurrence: { cron: "0 12 * * *" } } });
    await runProactivityHeartbeat();
    expect(await db.proactivityFinding.count()).toBe(0);
  });
});
