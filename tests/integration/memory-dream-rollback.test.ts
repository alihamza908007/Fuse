import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { createMemoryProposal, reviewMemoryProposal, writeMemoryFile } from "../../packages/memory/src";
import { rollbackMemoryDream } from "../../packages/memory/src/rollback";

function content(value: string) {
  return `---\nid: rollback_target\ntype: preference\ntitle: Rollback Target\ntags: []\nimportance: 0.7\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Rollback Target\n${value}\n`;
}

async function createRun(status: "COMPLETED" | "RUNNING" | "FAILED" = "COMPLETED") {
  return db.dreamRun.create({
    data: {
      trigger: "MANUAL",
      status,
      windowStart: new Date("2026-12-01T00:00:00.000Z"),
      windowEnd: new Date("2026-12-09T23:59:59.999Z")
    }
  });
}

async function exists(root: string, relativePath: string) {
  return fs.stat(path.join(root, relativePath)).then(() => true).catch(() => false);
}

describe("memory dream rollback", () => {
  let memoryRoot = "";
  const targetPath = "memory/preferences/rollback.md";

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-rollback-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    await db.memoryVersion.deleteMany();
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.memoryDocument.deleteMany();
    await db.dreamRun.deleteMany();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("restores the previous content of an approved update and records a new version", async () => {
    const run = await createRun();
    const previous = content("I prefer JavaScript for FUSE.");
    const proposed = content("I prefer TypeScript for FUSE.");
    await writeMemoryFile(memoryRoot, targetPath, previous);
    const proposal = await createMemoryProposal({
      operation: "UPDATE", targetPath, proposedContent: proposed,
      rationale: "The user clarified their preference.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    expect((await fs.readFile(path.join(memoryRoot, targetPath), "utf8"))).toBe(proposed);

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.alreadyRolledBack).toBe(false);
    expect(result.manifest).toMatchObject({
      status: "COMPLETED",
      summary: { restored: 1, removed: 0, skipped: 0, failed: 0 },
      items: [{ proposalId: proposal.id, operation: "UPDATE", targetPath, outcome: "RESTORED" }]
    });
    expect((await fs.readFile(path.join(memoryRoot, targetPath), "utf8"))).toBe(previous);
    const recorded = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(recorded.rollbackManifest).toMatchObject({ status: "COMPLETED" });
    const rollbackVersion = await db.memoryVersion.findFirst({ where: { dreamRunId: run.id, reason: `rolled back proposal ${proposal.id}` } });
    expect(rollbackVersion).not.toBeNull();
  });

  it("removes an approved create and keeps a recoverable copy", async () => {
    const run = await createRun();
    const proposed = content("A newly created preference.");
    const proposal = await createMemoryProposal({
      operation: "CREATE", targetPath, proposedContent: proposed,
      rationale: "The user stated a new preference.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    expect(await exists(memoryRoot, targetPath)).toBe(true);

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.manifest).toMatchObject({
      status: "COMPLETED",
      summary: { restored: 0, removed: 1, skipped: 0, failed: 0 },
      items: [{ proposalId: proposal.id, operation: "CREATE", outcome: "REMOVED" }]
    });
    expect(await exists(memoryRoot, targetPath)).toBe(false);
    expect(await exists(memoryRoot, `backups/rollback/${run.id}/${targetPath}`)).toBe(true);
    const document = await db.memoryDocument.findUnique({ where: { relativePath: targetPath } });
    expect(document?.status).toBe("archived");
  });

  it("reverses an approved archive by restoring the file and removing the archived copy", async () => {
    const run = await createRun();
    const original = content("A preference that was archived.");
    await writeMemoryFile(memoryRoot, targetPath, original);
    const proposal = await createMemoryProposal({
      operation: "ARCHIVE", targetPath,
      rationale: "The preference looks stale.", evidence: [], confidence: 0.7, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    expect(await exists(memoryRoot, targetPath)).toBe(false);
    const archivedFiles = await fs.readdir(path.join(memoryRoot, "memory/archived"));
    expect(archivedFiles.length).toBe(1);

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.manifest).toMatchObject({
      status: "COMPLETED",
      summary: { restored: 1, removed: 0, skipped: 0, failed: 0 },
      items: [{ proposalId: proposal.id, operation: "ARCHIVE", outcome: "RESTORED" }]
    });
    expect(await fs.readFile(path.join(memoryRoot, targetPath), "utf8")).toBe(original);
    expect(await fs.readdir(path.join(memoryRoot, "memory/archived"))).toHaveLength(0);
    const document = await db.memoryDocument.findUnique({ where: { relativePath: targetPath } });
    expect(document?.status).toBe("active");
  });

  it("skips files modified after approval and reports a partial rollback", async () => {
    const run = await createRun();
    const firstPath = "memory/preferences/first.md";
    const secondPath = "memory/preferences/second.md";
    const originalFirst = content("First previous value.");
    const originalSecond = content("Second previous value.");
    const proposedFirst = content("First proposed value.");
    const proposedSecond = content("Second proposed value.");
    await writeMemoryFile(memoryRoot, firstPath, originalFirst);
    await writeMemoryFile(memoryRoot, secondPath, originalSecond);
    const first = await createMemoryProposal({
      operation: "UPDATE", targetPath: firstPath, proposedContent: proposedFirst,
      rationale: "First update.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    const second = await createMemoryProposal({
      operation: "UPDATE", targetPath: secondPath, proposedContent: proposedSecond,
      rationale: "Second update.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, first.id, "approve");
    await reviewMemoryProposal(memoryRoot, second.id, "approve");
    await writeMemoryFile(memoryRoot, secondPath, content("Edited by hand after approval."));

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.manifest.status).toBe("PARTIAL");
    expect(result.manifest.summary).toMatchObject({ restored: 1, skipped: 1 });
    expect(result.manifest.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ targetPath: firstPath, outcome: "RESTORED" }),
      expect.objectContaining({ targetPath: secondPath, outcome: "SKIPPED" })
    ]));
    expect(await fs.readFile(path.join(memoryRoot, firstPath), "utf8")).toBe(originalFirst);
    expect(await fs.readFile(path.join(memoryRoot, secondPath), "utf8")).toBe(content("Edited by hand after approval."));
  });

  it("does not roll back twice or duplicate recorded versions", async () => {
    const run = await createRun();
    await writeMemoryFile(memoryRoot, targetPath, content("Previous."));
    const proposal = await createMemoryProposal({
      operation: "UPDATE", targetPath, proposedContent: content("Proposed."),
      rationale: "Update.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    const first = await rollbackMemoryDream(memoryRoot, run.id);
    const versionsAfterFirst = await db.memoryVersion.count({ where: { dreamRunId: run.id } });
    await writeMemoryFile(memoryRoot, targetPath, content("Changed after rollback."));

    const second = await rollbackMemoryDream(memoryRoot, run.id);

    expect(first.alreadyRolledBack).toBe(false);
    expect(second.alreadyRolledBack).toBe(true);
    expect(second.manifest).toEqual(first.manifest);
    expect((await fs.readFile(path.join(memoryRoot, targetPath), "utf8"))).toBe(content("Changed after rollback."));
    expect(await db.memoryVersion.count({ where: { dreamRunId: run.id } })).toBe(versionsAfterFirst);
  });

  it("refuses to roll back a run that is still active", async () => {
    const run = await createRun("RUNNING");
    await expect(rollbackMemoryDream(memoryRoot, run.id)).rejects.toThrow(/still active/i);
  });

  it("reports FAILED when a recorded snapshot is missing", async () => {
    const run = await createRun();
    const proposed = content("Proposed without a snapshot.");
    await writeMemoryFile(memoryRoot, targetPath, content("Previous."));
    const proposal = await createMemoryProposal({
      operation: "UPDATE", targetPath, proposedContent: proposed,
      rationale: "Update.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    await db.memoryVersion.updateMany({ where: { dreamRunId: run.id }, data: { snapshotPath: "backups/versions/missing.md" } });

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.manifest.status).toBe("FAILED");
    expect(result.manifest.items).toEqual([expect.objectContaining({ proposalId: proposal.id, outcome: "FAILED" })]);
    expect((await fs.readFile(path.join(memoryRoot, targetPath), "utf8"))).toBe(proposed);
  });
});

describe("memory dream rollback safety", () => {
  let memoryRoot = "";
  const targetPath = "memory/preferences/rollback-safety.md";

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-rollback-safety-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    await db.memoryVersion.deleteMany();
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.memoryDocument.deleteMany();
    await db.dreamRun.deleteMany();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("restores the pre-run state when several proposals touched one target", async () => {
    const run = await createRun();
    const original = content("A");
    const first = content("B");
    const second = content("C");
    await writeMemoryFile(memoryRoot, targetPath, original);
    const p1 = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: first, rationale: "First change.", evidence: [], confidence: 0.9, dreamRunId: run.id });
    await reviewMemoryProposal(memoryRoot, p1.id, "approve");
    const p2 = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: second, rationale: "Second change.", evidence: [], confidence: 0.9, dreamRunId: run.id });
    await reviewMemoryProposal(memoryRoot, p2.id, "approve");
    expect(await fs.readFile(path.join(memoryRoot, targetPath), "utf8")).toBe(second);

    const result = await rollbackMemoryDream(memoryRoot, run.id);

    expect(result.manifest).toMatchObject({ status: "COMPLETED", summary: { restored: 2 } });
    expect(await fs.readFile(path.join(memoryRoot, targetPath), "utf8")).toBe(original);
  });

  it("refuses to freeze a rollback while proposals are still pending", async () => {
    const run = await createRun();
    await writeMemoryFile(memoryRoot, targetPath, content("Original."));
    await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: content("Pending."), rationale: "Awaiting review.", evidence: [], confidence: 0.9, dreamRunId: run.id });

    await expect(rollbackMemoryDream(memoryRoot, run.id)).rejects.toThrow(/pending/i);

    const recorded = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(recorded.rollbackManifest).toBeNull();
  });

  it("does not record an empty manifest when nothing was approved", async () => {
    const run = await createRun();
    await writeMemoryFile(memoryRoot, targetPath, content("Original."));
    const proposal = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: content("Rejected."), rationale: "Rejected.", evidence: [], confidence: 0.9, dreamRunId: run.id });
    await reviewMemoryProposal(memoryRoot, proposal.id, "reject");

    await expect(rollbackMemoryDream(memoryRoot, run.id)).rejects.toThrow(/no approved/i);

    const recorded = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(recorded.rollbackManifest).toBeNull();
  });

  it("retries a failed rollback once the snapshot is available again", async () => {
    const run = await createRun();
    const original = content("Original.");
    const proposed = content("Proposed.");
    await writeMemoryFile(memoryRoot, targetPath, original);
    const proposal = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: proposed, rationale: "Update.", evidence: [], confidence: 0.9, dreamRunId: run.id });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    const version = await db.memoryVersion.findFirstOrThrow({ where: { dreamRunId: run.id } });
    const realSnapshot = version.snapshotPath;
    await db.memoryVersion.update({ where: { id: version.id }, data: { snapshotPath: "backups/versions/missing.md" } });

    const failed = await rollbackMemoryDream(memoryRoot, run.id);
    expect(failed.manifest.status).toBe("FAILED");

    await db.memoryVersion.update({ where: { id: version.id }, data: { snapshotPath: realSnapshot } });
    const retried = await rollbackMemoryDream(memoryRoot, run.id);

    expect(retried.alreadyRolledBack).toBe(false);
    expect(retried.manifest.status).toBe("COMPLETED");
    expect(await fs.readFile(path.join(memoryRoot, targetPath), "utf8")).toBe(original);
  });

  it("rejects a repeat rollback while a new proposal is pending", async () => {
    const run = await createRun();
    const original = content("Original.");
    await writeMemoryFile(memoryRoot, targetPath, original);
    const proposal = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: content("Changed."), rationale: "Update.", evidence: [], confidence: 0.9, dreamRunId: run.id });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    await rollbackMemoryDream(memoryRoot, run.id);

    const pending = await createMemoryProposal({ operation: "UPDATE", targetPath, proposedContent: content("Later."), rationale: "Later change.", evidence: [], confidence: 0.9, dreamRunId: run.id });

    await expect(rollbackMemoryDream(memoryRoot, run.id)).rejects.toThrow(/pending/i);
    expect(pending.status).toBe("PENDING");

    const recorded = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(recorded.rollbackManifest).toMatchObject({ status: "COMPLETED" });
  });
});
