import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { createMemoryProposal } from "../../packages/memory/src";

const TARGET = "memory/preferences/phase8-conflict-dedupe-eval.md";
const REVISED_TARGET = "memory/preferences/phase8-conflict-dedupe-eval-revised.md";

function contentFor(statement: string): string {
  return [
    "---",
    "id: phase8_conflict_dedupe",
    "type: preference",
    "title: Editor Theme",
    "tags: []",
    "importance: 0.8",
    "sensitivity: normal",
    "status: active",
    "sources: []",
    "---",
    "",
    "# Editor Theme",
    statement
  ].join("\n");
}

describe("memory conflict and dedupe evaluation", () => {
  const targets = [TARGET, REVISED_TARGET];
  const createdProposalIds: string[] = [];

  beforeEach(async () => {
    createdProposalIds.length = 0;
    await db.memoryProposal.deleteMany({ where: { targetPath: { in: targets } } });
    await db.memoryConflict.deleteMany({ where: { topic: { in: targets } } });
  });

  afterEach(async () => {
    if (createdProposalIds.length > 0) {
      await db.memoryProposal.deleteMany({ where: { id: { in: createdProposalIds } } });
      createdProposalIds.length = 0;
    }
    await db.memoryProposal.deleteMany({ where: { targetPath: { in: targets } } });
    await db.memoryConflict.deleteMany({ where: { topic: { in: targets } } });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("returns the same row for a duplicate pending proposal", async () => {
    const input = {
      operation: "CREATE" as const,
      targetPath: TARGET,
      proposedContent: contentFor("The user prefers dark mode."),
      rationale: "Stable preference.",
      evidence: [{ sourcePath: "conversation/message-1", quote: "I prefer dark mode." }],
      confidence: 0.9
    };
    const first = await createMemoryProposal(input);
    createdProposalIds.push(first.id);
    const second = await createMemoryProposal(input);

    expect(second.id).toBe(first.id);
    const rows = await db.memoryProposal.findMany({ where: { targetPath: TARGET } });
    expect(rows).toHaveLength(1);
    expect(await db.memoryConflict.count({ where: { topic: TARGET } })).toBe(0);
  });

  it("records a conflict when pending content conflicts for the same target", async () => {
    const first = await createMemoryProposal({
      operation: "CREATE",
      targetPath: REVISED_TARGET,
      proposedContent: contentFor("The user prefers dark mode."),
      rationale: "Stable preference.",
      evidence: [{ sourcePath: "conversation/message-1", quote: "I prefer dark mode." }],
      confidence: 0.9
    });
    createdProposalIds.push(first.id);
    const conflicting = await createMemoryProposal({
      operation: "CREATE",
      targetPath: REVISED_TARGET,
      proposedContent: contentFor("The user prefers light mode."),
      rationale: "Conflicting statement.",
      evidence: [{ sourcePath: "conversation/message-2", quote: "I prefer light mode." }],
      confidence: 0.8
    });
    createdProposalIds.push(conflicting.id);

    expect(conflicting.id).not.toBe(first.id);
    const conflicts = await db.memoryConflict.findMany({ where: { topic: REVISED_TARGET } });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.paths).toContain(REVISED_TARGET);
    const statements = conflicts[0]?.statements as Array<{ proposalId?: string }>;
    expect(statements.map((statement) => statement.proposalId)).toEqual(expect.arrayContaining([first.id, conflicting.id]));
  });
});
