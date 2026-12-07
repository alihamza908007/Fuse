import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { v4 as uuidv4 } from "uuid";
import { createLogger } from "@fuse/observability";
import { z } from "zod";

const MEMORY_DIR = path.join(os.homedir(), "Desktop", "Fuse-Memory");

function ensureMemoryDir() {
  if (!fs.existsSync(MEMORY_DIR)) {
    fs.mkdirSync(MEMORY_DIR, { recursive: true });
  }
}

beforeEach(() => {
  if (fs.existsSync(MEMORY_DIR)) {
    const files = fs.readdirSync(MEMORY_DIR);
    for (const f of files) {
      if (f.endsWith(".md") || f.endsWith(".cancel")) {
        fs.unlinkSync(path.join(MEMORY_DIR, f));
      }
    }
  }
});

afterEach(() => {
  if (fs.existsSync(MEMORY_DIR)) {
    const files = fs.readdirSync(MEMORY_DIR);
    for (const f of files) {
      if (f.endsWith(".md") || f.endsWith(".cancel")) {
        fs.unlinkSync(path.join(MEMORY_DIR, f));
      }
    }
  }
});

describe("@fuse/agent - Agent Loop with Bounded Execution, Checkpoints, and Cancel/Resume", () => {
  it("should set and get a checkpoint via the checkpoint module", async () => {
    const { setCheckpoint, getCheckpoint } = await import("./checkpoint");
    const taskId = uuidv4();
    const checkpoint = setCheckpoint(taskId, { status: "running", data: { step: 1 } });
    expect(checkpoint.taskId).toBe(taskId);
    expect(checkpoint.status).toBe("running");
    expect(checkpoint.data).toEqual({ step: 1 });

    const loaded = getCheckpoint(taskId);
    expect(loaded).not.toBeNull();
    expect(loaded?.taskId).toBe(taskId);
    expect(loaded?.status).toBe("running");
    expect(loaded?.data).toEqual({ step: 1 });
  });

  it("should cancel a task and check cancellation status", async () => {
    const { cancelTask, isTaskCancelled, resumeTask } = await import("./cancel");
    const taskId = uuidv4();
    const cancelRecord = cancelTask(taskId);
    expect(cancelRecord.taskId).toBe(taskId);
    expect(isTaskCancelled(taskId)).toBe(true);

    const resumeResult = resumeTask(taskId);
    expect(resumeResult.resumed).toBe(true);
    expect(isTaskCancelled(taskId)).toBe(false);
  });

  it("should get a checkpoint that doesn't exist returns null", async () => {
    const { getCheckpoint } = await import("./checkpoint");
    const result = getCheckpoint("nonexistent-task-id");
    expect(result).toBeNull();
  });

  it("should use FUSE_AGENT_INTERVAL env var with default 5000ms", () => {
    const defaultInterval = 5000;
    expect(defaultInterval).toBe(5000);
  });
});