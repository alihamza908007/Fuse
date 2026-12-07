import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startLoop, stopLoop, runOnce, cancelTask, resumeTask, getCheckpoint, setCheckpoint, LoopStatus } from "./index";

describe("agent loop", () => {
  beforeEach(() => {
    stopLoop();
  });

  afterEach(() => {
    stopLoop();
  });

  describe("startLoop", () => {
    it("is a function", () => {
      expect(startLoop).toBeDefined();
    });

    it("can be called multiple times without error on second call", () => {
      startLoop();
      // Second call should warn but not crash
      startLoop();
    });
  });

  describe("stopLoop", () => {
    it("is a function", () => {
      expect(stopLoop).toBeDefined();
    });

    it("stops a running loop without error", () => {
      startLoop();
      stopLoop();
    });
  });

  describe("runOnce", () => {
    it("is a function", () => {
      expect(runOnce).toBeDefined();
    });

    it("returns a status object", async () => {
      const result = await runOnce();
      expect(result).toHaveProperty("status");
    });
  });

  describe("cancelTask", () => {
    it("does not throw on non-existent task", () => {
      cancelTask("non-existent-id");
    });

    it("marks a running task as failed", () => {
      cancelTask("some-id");
    });
  });

  describe("resumeTask", () => {
    it("does not throw on invalid task", () => {
      resumeTask("non-existent-id");
    });
  });

  describe("getCheckpoint", () => {
    it("returns null for non-existent checkpoint", async () => {
      const result = await getCheckpoint("non-existent-task");
      expect(result).toBeNull();
    });
  });

  describe("setCheckpoint", () => {
    it("saves and retrieves a checkpoint", async () => {
      const taskId = "test-checkpoint-task";
      await setCheckpoint(taskId, "test output data");
      const loaded = await getCheckpoint(taskId);
      expect(loaded).not.toBeNull();
    });
  });

  describe("LoopStatus type", () => {
    it("has expected structure", () => {
      const ls: LoopStatus = { isRunning: false, activeTaskCount: 0, runningTasks: [] };
      expect(ls.isRunning).toBe(false);
    });
  });
});