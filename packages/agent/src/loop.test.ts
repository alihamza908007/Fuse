import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import agentLoop from "./loop";

let memoryRoot = "";
beforeEach(async () => {
  memoryRoot = await mkdtemp(path.join(tmpdir(), "fuse-agent-loop-"));
  vi.stubEnv("DATABASE_URL", "postgresql://fuse:fuse@127.0.0.1:55432/fuse");
  vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
  agentLoop.stop();
});
afterEach(async () => {
  agentLoop.stop();
  vi.unstubAllEnvs();
  await rm(memoryRoot, { recursive: true, force: true });
});

describe("AgentLoopInterface", () => {
  it("writes an iteration checkpoint without touching the user's memory directory", async () => {
    await expect(agentLoop.runOnce()).resolves.toEqual({ status: "completed" });
    expect(agentLoop.getCheckpoint("agent-loop-main")?.data?.iteration).toBe(1);
  });

  it("reports active polling state", () => {
    agentLoop.start();
    expect(agentLoop.getStatus().isRunning).toBe(true);
    agentLoop.stop();
    expect(agentLoop.getStatus().isRunning).toBe(false);
  });
});
