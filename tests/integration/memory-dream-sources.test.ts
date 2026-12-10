import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { runMemoryDream, type MemoryDreamDependencies } from "../../packages/memory/src";

const WINDOW = {
  windowStart: new Date("2026-12-04T00:00:00.000Z"),
  windowEnd: new Date("2026-12-10T12:00:00.000Z")
};

function dailyNote(date: string, body: string, sensitivity = "private") {
  return `---\nid: daily_${date.replace(/-/g, "_")}\ntype: daily\ntitle: ${date}\ntags: []\nimportance: 0.5\nsensitivity: ${sensitivity}\nstatus: active\nsources: []\n---\n\n# ${date}\n${body}\n`;
}

const proposedContent = "---\nid: from_daily\ntype: preference\ntitle: From Daily\ntags: []\nimportance: 0.8\nsensitivity: private\nstatus: active\nsources: []\n---\n\n# From Daily\nI prefer TypeScript for FUSE.\n";

describe("memory dream sources", () => {
  let memoryRoot = "";
  let conversationId = "";

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-sources-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    await db.memoryVersion.deleteMany();
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.memoryDocument.deleteMany();
    await db.dreamRun.deleteMany();
    const conversation = await db.conversation.create({ data: { title: "Sources" } });
    conversationId = conversation.id;
    await db.message.create({
      data: { conversationId, role: "USER", content: "Remember that I prefer TypeScript for FUSE.", createdAt: new Date("2026-12-08T10:00:00.000Z") }
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (conversationId) await db.conversation.delete({ where: { id: conversationId } }).catch(() => undefined);
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("loads only eligible daily notes, excludes secrets, and never rewrites daily history", async () => {
    const inWindow = dailyNote("2026-12-08", "I prefer TypeScript for FUSE.");
    const outOfWindow = dailyNote("2026-11-01", "This note is outside the window.");
    const secret = dailyNote("2026-12-09", "The vault code is 1234.", "secret");
    await fs.mkdir(path.join(memoryRoot, "memory/daily"), { recursive: true });
    for (const [name, content] of [["2026-12-08.md", inWindow], ["2026-11-01.md", outOfWindow], ["2026-12-09.md", secret]] as const) {
      await fs.writeFile(path.join(memoryRoot, "memory/daily", name), content);
    }
    const before = await Promise.all(["2026-12-08.md", "2026-11-01.md", "2026-12-09.md"].map((name) => fs.readFile(path.join(memoryRoot, "memory/daily", name))));

    let payload = "";
    const chat: MemoryDreamDependencies["chat"] = async (_model, messages) => {
      payload = JSON.stringify(messages);
      return JSON.stringify({
        summary: "A durable preference was found in the daily notes.",
        proposals: [{
          operation: "CREATE",
          targetPath: "memory/preferences/from-daily.md",
          proposedContent,
          rationale: "The daily note records a stable preference.",
          evidence: [{ sourcePath: "memory/daily/2026-12-08.md", quote: "I prefer TypeScript for FUSE." }],
          confidence: 0.9
        }]
      });
    };
    const run = await db.dreamRun.create({ data: { trigger: "MANUAL", status: "QUEUED", windowStart: WINDOW.windowStart, windowEnd: WINDOW.windowEnd } });

    const result = await runMemoryDream(
      { dreamRunId: run.id, root: memoryRoot, ...WINDOW },
      { getMemoryModel: async () => "local-memory-model", chat }
    );

    expect(result.statistics).toMatchObject({ dailyNotes: 1, candidates: 1, proposals: 1 });
    // Other integration files share this database and may leave in-window messages.
    expect(result.statistics.activityMessages).toBeGreaterThanOrEqual(1);
    expect(payload).toContain("I prefer TypeScript for FUSE.");
    expect(payload).toContain("Remember that I prefer TypeScript");
    expect(payload).not.toContain("vault code");
    expect(payload).not.toContain("outside the window");
    const after = await Promise.all(["2026-12-08.md", "2026-11-01.md", "2026-12-09.md"].map((name) => fs.readFile(path.join(memoryRoot, "memory/daily", name))));
    for (let index = 0; index < before.length; index += 1) expect(after[index]?.equals(before[index] ?? Buffer.alloc(0))).toBe(true);

    const proposal = await db.memoryProposal.findFirstOrThrow({ where: { dreamRunId: run.id } });
    expect(proposal.status).toBe("PENDING");
    expect(await fs.stat(path.join(memoryRoot, proposal.targetPath)).then(() => true).catch(() => false)).toBe(false);
  });
});
