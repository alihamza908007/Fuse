import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { proposeConversationMemories } from "../../packages/agent/src";
import type { OllamaClient } from "../../packages/ollama/src";

const TARGETS = [
  "memory/preferences/phase8-extraction-eval.md",
  "memory/preferences/phase8-low-confidence.md",
  "memory/preferences/phase8-unquoted.md",
  "../phase8-unsafe.md"
];

const validContent = [
  "---",
  "id: phase8_extraction_eval",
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
  "I prefer dark mode in editors."
].join("\n");

function extractionItem(overrides: Record<string, unknown> = {}) {
  return {
    operation: "CREATE",
    path: TARGETS[0],
    content: validContent,
    rationale: "The user stated a stable preference.",
    evidence: ["I prefer dark mode in editors."],
    confidence: 0.9,
    importance: 0.8,
    ...overrides
  };
}

describe("memory extraction evaluation", () => {
  let memoryRoot = "";

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-extraction-eval-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    await db.memoryProposal.deleteMany({ where: { targetPath: { in: TARGETS } } });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.memoryProposal.deleteMany({ where: { targetPath: { in: TARGETS } } });
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("keeps only the valid proposal and reaches precision and recall of 1.0", async () => {
    const modelOutput = JSON.stringify({
      items: [
        extractionItem(),
        extractionItem({ path: TARGETS[1], content: validContent.replace("phase8_extraction_eval", "phase8_low"), confidence: 0.3 }),
        extractionItem({ path: TARGETS[2], content: validContent.replace("phase8_extraction_eval", "phase8_unquoted"), evidence: ["This quote never appears in the transcript."] }),
        extractionItem({ path: TARGETS[3], content: validContent.replace("phase8_extraction_eval", "phase8_unsafe") })
      ]
    });
    const client = {
      chat: vi.fn(async () => ({ content: modelOutput, promptTokens: 10, completionTokens: 10 }))
    } as unknown as OllamaClient;

    const created = await proposeConversationMemories({
      runId: "eval-extraction-run",
      modelName: "fake-model",
      userContent: "I prefer dark mode in editors.",
      assistantContent: "Noted.",
      client,
      onEvent: async () => undefined
    });

    expect(created).toBe(1);
    const proposals = await db.memoryProposal.findMany({
      where: { targetPath: { in: TARGETS } },
      select: { targetPath: true, status: true, confidence: true }
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      targetPath: TARGETS[0],
      status: "PENDING",
      confidence: 0.9
    });
    const expected = new Set([TARGETS[0]]);
    const createdPaths = new Set(proposals.map((proposal) => proposal.targetPath));
    const truePositive = [...createdPaths].filter((target) => expected.has(target)).length;
    expect(truePositive / createdPaths.size).toBe(1);
    expect(truePositive / expected.size).toBe(1);
    await expect(fs.stat(path.join(memoryRoot, TARGETS[2]!))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
