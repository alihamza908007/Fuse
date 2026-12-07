import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelTask, getCheckpoint, resumeTask, runOnce, setCheckpoint, startLoop, stopLoop } from "./index";
import type { LoopStatus } from "./index";

let memoryRoot = "";

beforeEach(async () => {
  memoryRoot = await mkdtemp(path.join(tmpdir(), "fuse-agent-test-"));
  vi.stubEnv("DATABASE_URL", "postgresql://fuse:fuse@127.0.0.1:55432/fuse");
  vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
  stopLoop();
});

afterEach(async () => {
  stopLoop();
  vi.unstubAllEnvs();
  await rm(memoryRoot, { recursive: true, force: true });
});

describe("agent foundation helpers", () => {
  it("starts and stops the polling loop more than once", () => {
    startLoop(); startLoop(); stopLoop(); stopLoop();
  });

  it("returns an explicit result from one loop iteration", async () => {
    await expect(runOnce()).resolves.toEqual({ status: "completed" });
  });

  it("persists, cancels and resumes task records under the configured memory root", () => {
    const taskId = "agent-test-task";
    setCheckpoint(taskId, "checkpoint output");
    expect(getCheckpoint(taskId)?.data?.output).toBe("checkpoint output");
    cancelTask(taskId);
    expect(resumeTask(taskId).resumed).toBe(true);
  });

  it("exposes typed loop status", () => {
    const status: LoopStatus = { isRunning: false, activeTaskCount: 0, runningTasks: [] };
    expect(status.isRunning).toBe(false);
  });
});
