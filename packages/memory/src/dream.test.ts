import { beforeEach, describe, expect, it, vi } from "vitest";
import { runMemoryDream, type MemoryDreamDependencies, type MemoryDreamInput } from "./dream";
import { parseMemoryMarkdown } from "./markdown";

const doc = "---\nid: decision-1\ntype: decision\ntitle: Decision\ntags: []\nimportance: 0.7\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Decision\nUse TypeScript for the service.\n";
const sourcePath = "conversation/message-1";

function input(overrides: Partial<MemoryDreamInput> = {}): MemoryDreamInput {
  return {
    dreamRunId: "dream-1",
    root: "/tmp/fuse-memory",
    windowStart: new Date("2026-12-01T00:00:00.000Z"),
    windowEnd: new Date("2026-12-09T23:59:59.999Z"),
    ...overrides
  };
}

function output(proposalOverrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    summary: "A durable technical decision was identified.",
    proposals: [{
      operation: "CREATE",
      targetPath: "memory/decisions/typescript.md",
      proposedContent: doc,
      rationale: "The user expressed a durable implementation preference.",
      evidence: [{ sourcePath, quote: "Use TypeScript" }],
      confidence: 0.92,
      importance: 0.8,
      ...proposalOverrides
    }]
  });
}

function dependencies(overrides: Partial<MemoryDreamDependencies> = {}): MemoryDreamDependencies {
  return {
    claimRun: vi.fn().mockResolvedValue(true),
    completeRun: vi.fn().mockResolvedValue(undefined),
    failRun: vi.fn().mockResolvedValue(undefined),
    getMemoryModel: vi.fn().mockResolvedValue("local-memory-model"),
    loadSources: vi.fn().mockResolvedValue({ dailyNotes: [], activity: [{ sourcePath, text: "Use TypeScript for the service." }] }),
    getPendingProposals: vi.fn().mockResolvedValue([]),
    readTarget: vi.fn().mockResolvedValue(null),
    createProposal: vi.fn().mockImplementation(async (proposal) => ({ id: "proposal-1", targetPath: proposal.targetPath, operation: proposal.operation, proposedContent: proposal.proposedContent ?? null, rationale: proposal.rationale, dreamRunId: proposal.dreamRunId })),
    recordConflict: vi.fn().mockResolvedValue(undefined),
    chat: vi.fn().mockResolvedValue(output()),
    ...overrides
  };
}

describe("memory dreaming", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates an evidence-backed pending proposal and completes the run", async () => {
    const deps = dependencies();
    const result = await runMemoryDream(input(), deps);

    expect(result.statistics).toMatchObject({ activityMessages: 1, candidates: 1, proposals: 1, duplicates: 0 });
    expect(deps.createProposal).toHaveBeenCalledWith(expect.objectContaining({
      operation: "CREATE",
      targetPath: "memory/decisions/typescript.md",
      dreamRunId: "dream-1",
      evidence: [{ sourcePath, quote: "Use TypeScript" }]
    }));
    expect(deps.completeRun).toHaveBeenCalledWith("dream-1", "A durable technical decision was identified.", expect.objectContaining({ proposals: 1 }));
    expect(deps.failRun).not.toHaveBeenCalled();
  });

  it("fails the run when the model returns malformed JSON", async () => {
    const deps = dependencies({ chat: vi.fn().mockResolvedValue("not-json") });
    await expect(runMemoryDream(input(), deps)).rejects.toThrow("invalid JSON");
    expect(deps.failRun).toHaveBeenCalledWith("dream-1", "The MEMORY model returned invalid JSON.");
    expect(deps.createProposal).not.toHaveBeenCalled();
  });

  it("completes an empty window without requiring a configured model", async () => {
    const deps = dependencies({
      getMemoryModel: vi.fn().mockResolvedValue(null),
      loadSources: vi.fn().mockResolvedValue({ dailyNotes: [], activity: [] })
    });

    const result = await runMemoryDream(input(), deps);

    expect(result.statistics.candidates).toBe(0);
    expect(deps.completeRun).toHaveBeenCalledOnce();
    expect(deps.getMemoryModel).not.toHaveBeenCalled();
    expect(deps.chat).not.toHaveBeenCalled();
  });

  it("deduplicates a proposal whose content hash already matches the current file", async () => {
    const deps = dependencies({
      chat: vi.fn().mockResolvedValue(output({ operation: "UPDATE", targetPath: "memory/decisions/typescript.md" })),
      readTarget: vi.fn().mockResolvedValue({ content: doc, hash: parseMemoryMarkdown("memory/decisions/typescript.md", doc).hash, sensitivity: "normal" })
    });

    const result = await runMemoryDream(input(), deps);

    expect(result.statistics.duplicates).toBe(1);
    expect(deps.createProposal).not.toHaveBeenCalled();
  });

  it("records a conflict when a pending proposal differs for the same target", async () => {
    const deps = dependencies({
      getPendingProposals: vi.fn().mockResolvedValue([{
        id: "prior-proposal",
        targetPath: "memory/decisions/typescript.md",
        operation: "CREATE",
        proposedContent: "A different proposal.",
        rationale: "Prior rationale"
      }])
    });

    const result = await runMemoryDream(input(), deps);

    expect(result.statistics.conflicts).toBe(1);
    expect(deps.recordConflict).toHaveBeenCalledWith(expect.objectContaining({
      topic: "memory/decisions/typescript.md",
      paths: ["memory/decisions/typescript.md"]
    }));
  });

  it("rejects evidence that does not occur in its cited source", async () => {
    const deps = dependencies({ chat: vi.fn().mockResolvedValue(output({ evidence: [{ sourcePath, quote: "The assistant invented this" }] })) });

    const result = await runMemoryDream(input(), deps);

    expect(result.statistics.unsupportedEvidence).toBe(1);
    expect(result.statistics.proposals).toBe(0);
    expect(deps.createProposal).not.toHaveBeenCalled();
  });

  it("rejects windows longer than the bounded 31-day limit", async () => {
    const deps = dependencies();
    await expect(runMemoryDream(input({ windowStart: new Date("2026-10-01T00:00:00.000Z") }), deps)).rejects.toThrow(/31 days/);
    await expect(runMemoryDream(input({ windowStart: new Date("2026-10-01T23:59:00.000Z"), windowEnd: new Date("2026-11-01T00:00:00.000Z") }), deps)).rejects.toThrow(/31 days/);
    expect(deps.claimRun).not.toHaveBeenCalled();
  });
});

describe("memory dream safety", () => {
  beforeEach(() => vi.clearAllMocks());

  it("allows consolidation enough time for a real local model", async () => {
    const { MEMORY_DREAM_TIMEOUT_MS } = await import("./dream");
    expect(MEMORY_DREAM_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
  });

  it("never lowers an existing target's sensitivity", async () => {
    const deps = dependencies({
      chat: vi.fn().mockResolvedValue(output({
        operation: "UPDATE",
        targetPath: "memory/decisions/typescript.md",
        proposedContent: doc.replace("sensitivity: normal", "sensitivity: normal")
      })),
      readTarget: vi.fn().mockResolvedValue({ content: doc, hash: parseMemoryMarkdown("memory/decisions/typescript.md", doc).hash, sensitivity: "private" })
    });

    const result = await runMemoryDream(input(), deps);

    expect(result.statistics.proposals).toBe(0);
    expect(result.statistics.invalidTargets).toBe(1);
    expect(deps.createProposal).not.toHaveBeenCalled();
  });

  it("passes the cancellation signal to the model call", async () => {
    const controller = new AbortController();
    const chat = vi.fn(async (_model: string, _messages: unknown, signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      return output();
    });
    const deps = dependencies({ signal: controller.signal, chat: chat as never });

    await runMemoryDream(input(), deps);

    expect(chat).toHaveBeenCalledOnce();
  });

  it("does not call the model when the run was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const deps = dependencies({ signal: controller.signal, chat: vi.fn().mockResolvedValue(output()) });

    await expect(runMemoryDream(input(), deps)).rejects.toThrow(/cancel/i);

    expect(deps.chat).not.toHaveBeenCalled();
    expect(deps.failRun).toHaveBeenCalled();
  });
});
