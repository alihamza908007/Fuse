import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { db } from "../../packages/database/src";
import { createMemoryProposal, reviewMemoryProposal, writeMemoryFile } from "../../packages/memory/src";
import { setMemoryDreamDependenciesForTests } from "../../apps/web/src/lib/memory-dream";
import { GET as listDreamRoute, POST as createDreamRoute } from "../../apps/web/src/app/api/v1/memory/dream/route";
import { GET as getDreamRoute } from "../../apps/web/src/app/api/v1/memory/dream/[id]/route";
import { POST as rollbackDreamRoute } from "../../apps/web/src/app/api/v1/memory/dream/[id]/rollback/route";
import { POST as reviewProposalRoute } from "../../apps/web/src/app/api/v1/memory/proposals/[id]/review/route";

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
    await db.memoryVersion.deleteMany();
    await db.memoryDocument.deleteMany();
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
    expect(await detail.json()).toMatchObject({ run: { id: body.run.id, status: "COMPLETED", proposals: [{ id: proposal.id, status: "PENDING", dreamRunId: body.run.id }], conflicts: [], versions: [] } });

    const history = await listDreamRoute(new Request(`${ORIGIN}/api/v1/memory/dream?limit=5`));
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject([{ id: body.run.id, proposalCount: 1, conflictCount: 0, versionCount: 0 }]);
  });

  it("attributes an approved dream proposal's prior-content snapshot to its run", async () => {
    const run = await db.dreamRun.create({ data: { trigger: "MANUAL", windowStart: new Date(WINDOW.windowStart), windowEnd: new Date(WINDOW.windowEnd), status: "COMPLETED" } });
    const currentContent = proposedContent.replace("I prefer TypeScript for FUSE.", "I prefer JavaScript for FUSE.");
    await writeMemoryFile(memoryRoot, "memory/preferences/engineering.md", currentContent);
    const proposal = await createMemoryProposal({
      operation: "UPDATE", targetPath: "memory/preferences/engineering.md", proposedContent,
      rationale: "The user clarified their preference.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    const review = await reviewProposalRoute(new Request(`${ORIGIN}/api/v1/memory/proposals/${proposal.id}/review`, {
      method: "POST", headers: { origin: ORIGIN, host: "127.0.0.1:3210", "content-type": "application/json" }, body: JSON.stringify({ action: "approve" })
    }), { params: Promise.resolve({ id: proposal.id }) });
    expect(review.status).toBe(200);
    const version = await db.memoryVersion.findFirstOrThrow({ where: { dreamRunId: run.id } });
    expect(version.reason).toContain(`approved proposal ${proposal.id}`);
    const detail = await getDreamRoute(new Request(`${ORIGIN}/api/v1/memory/dream/${run.id}`), { params: Promise.resolve({ id: run.id }) });
    expect(await detail.json()).toMatchObject({ run: { versions: [{ id: version.id, dreamRunId: run.id, relativePath: "memory/preferences/engineering.md" }] } });
  });

  it("rejects a manual run while another run is active", async () => {
    configureDream();
    await db.dreamRun.create({ data: { trigger: "SCHEDULED", status: "RUNNING", startedAt: new Date(), windowStart: new Date("2026-11-01T00:00:00.000Z"), windowEnd: new Date("2026-11-02T00:00:00.000Z") } });
    const response = await createDreamRoute(request(WINDOW));
    expect(response.status).toBe(409);
    expect(await db.dreamRun.count()).toBe(1);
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

  it("rolls back an approved run through the origin-protected API", async () => {
    const run = await db.dreamRun.create({ data: { trigger: "MANUAL", windowStart: new Date(WINDOW.windowStart), windowEnd: new Date(WINDOW.windowEnd), status: "COMPLETED" } });
    const previous = proposedContent.replace("I prefer TypeScript for FUSE.", "I prefer JavaScript for FUSE.");
    await writeMemoryFile(memoryRoot, "memory/preferences/engineering.md", previous);
    const proposal = await createMemoryProposal({
      operation: "UPDATE", targetPath: "memory/preferences/engineering.md", proposedContent,
      rationale: "The user clarified their preference.", evidence: [], confidence: 0.9, dreamRunId: run.id
    });
    await reviewMemoryProposal(memoryRoot, proposal.id, "approve");
    const requestFor = (origin = ORIGIN) => new Request(`${ORIGIN}/api/v1/memory/dream/${run.id}/rollback`, { method: "POST", headers: { origin, host: "127.0.0.1:3210" } });

    const denied = await rollbackDreamRoute(requestFor("http://evil.example"), { params: Promise.resolve({ id: run.id }) });
    expect(denied.status).toBe(403);
    expect(await fs.readFile(path.join(memoryRoot, "memory/preferences/engineering.md"), "utf8")).toBe(proposedContent);

    const response = await rollbackDreamRoute(requestFor(), { params: Promise.resolve({ id: run.id }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ alreadyRolledBack: false, manifest: { status: "COMPLETED", items: [{ targetPath: "memory/preferences/engineering.md", outcome: "RESTORED" }] } });
    expect(await fs.readFile(path.join(memoryRoot, "memory/preferences/engineering.md"), "utf8")).toBe(previous);

    const repeated = await rollbackDreamRoute(requestFor(), { params: Promise.resolve({ id: run.id }) });
    expect(await repeated.json()).toMatchObject({ alreadyRolledBack: true, manifest: { status: "COMPLETED" } });

    const detail = await getDreamRoute(new Request(`${ORIGIN}/api/v1/memory/dream/${run.id}`), { params: Promise.resolve({ id: run.id }) });
    expect(await detail.json()).toMatchObject({ run: { rollbackManifest: { status: "COMPLETED" } } });
    const history = await listDreamRoute(new Request(`${ORIGIN}/api/v1/memory/dream?limit=5`));
    expect(await history.json()).toMatchObject([{ id: run.id, rollbackStatus: "COMPLETED" }]);

    const missing = await rollbackDreamRoute(requestFor(), { params: Promise.resolve({ id: "missing" }) });
    expect(missing.status).toBe(404);
  });
});
