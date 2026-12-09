import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { setMemoryDreamDependenciesForTests } from "../../apps/web/src/lib/memory-dream";
import { POST as createDreamRoute } from "../../apps/web/src/app/api/v1/memory/dream/route";
import { GET as getDreamRoute } from "../../apps/web/src/app/api/v1/memory/dream/[id]/route";

const ORIGIN = "http://127.0.0.1:3210";
const WINDOW = {
  windowStart: "2026-12-01T00:00:00.000Z",
  windowEnd: "2026-12-09T23:59:59.999Z"
};
const proposedContent = "---\nid: phase4_preference\ntype: preference\ntitle: Engineering Preference\ntags: []\nimportance: 0.8\nsensitivity: normal\nstatus: active\nsources: []\n---\n\n# Engineering Preference\nI prefer TypeScript for FUSE.\n";

function request(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/memory/dream`, {
    method: "POST",
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function configureDream(deps: { chat?: () => Promise<string> } = {}) {
  setMemoryDreamDependenciesForTests({
    getMemoryModel: async () => "local-memory-model",
    loadSources: async () => ({ dailyNotes: [], activity: [{ sourcePath: "conversation/message-1", text: "I prefer TypeScript for FUSE." }] }),
    chat: async () => deps.chat ? deps.chat() : JSON.stringify({
      summary: "The user has a stable engineering preference.",
      proposals: [{
        operation: "CREATE",
        targetPath: "memory/preferences/engineering.md",
        proposedContent,
        rationale: "The user stated a stable preference.",
        evidence: [{ sourcePath: "conversation/message-1", quote: "I prefer TypeScript for FUSE." }],
        confidence: 0.9,
        importance: 0.8
      }]
    })
  });
}

describe("manual memory dream API", () => {
  let memoryRoot = "";

  beforeEach(async () => {
    memoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-memory-dream-api-"));
    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    setMemoryDreamDependenciesForTests(null);
    await db.memoryProposal.deleteMany();
    await db.memoryConflict.deleteMany();
    await db.dreamRun.deleteMany();
  });

  afterEach(async () => {
    setMemoryDreamDependenciesForTests(null);
    vi.unstubAllEnvs();
    if (memoryRoot) await fs.rm(memoryRoot, { recursive: true, force: true });
  });

  afterAll(async () => { await db.$disconnect(); });

  it("rejects cross-origin requests before creating a run", async () => {
    const response = await createDreamRoute(request(WINDOW, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await db.dreamRun.count()).toBe(0);
  });

  it("validates the requested date window", async () => {
    const response = await createDreamRoute(request({ windowStart: "not-a-date", windowEnd: WINDOW.windowEnd }));
    expect(response.status).toBe(422);
    const tooWide = await createDreamRoute(request({ windowStart: "2026-10-01T23:59:00.000Z", windowEnd: "2026-11-01T00:00:00.000Z" }));
    expect(tooWide.status).toBe(422);
    expect(await db.dreamRun.count()).toBe(0);
  });

  it("runs manually, creates a pending proposal, and exposes run status", async () => {
    configureDream();
    const response = await createDreamRoute(request(WINDOW));
    expect(response.status).toBe(201);
    const body = await response.json() as { run: { id: string; status: string; summary: string } };
    expect(body.run).toMatchObject({ status: "COMPLETED", summary: "The user has a stable engineering preference." });

    const proposal = await db.memoryProposal.findFirstOrThrow({ where: { dreamRunId: body.run.id } });
    expect(proposal.status).toBe("PENDING");
    expect(proposal.targetPath).toBe("memory/preferences/engineering.md");
    await expect(fs.stat(path.join(memoryRoot, proposal.targetPath))).rejects.toMatchObject({ code: "ENOENT" });

    const detail = await getDreamRoute(new Request(`${ORIGIN}/api/v1/memory/dream/${body.run.id}`), { params: Promise.resolve({ id: body.run.id }) });
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ run: { id: body.run.id, status: "COMPLETED" } });
  });

  it("reuses an in-progress run for a duplicate window submission", async () => {
    let markEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    configureDream({ chat: async () => {
      markEntered();
      await gate;
      return JSON.stringify({ summary: "No proposals.", proposals: [] });
    } });

    const firstRequest = createDreamRoute(request(WINDOW));
    await entered;
    const duplicate = await createDreamRoute(request(WINDOW));
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toMatchObject({ reused: true, run: { status: "RUNNING" } });
    release();
    expect((await firstRequest).status).toBe(201);
    expect(await db.dreamRun.count()).toBe(1);
  });
});
