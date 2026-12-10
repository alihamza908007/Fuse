import { describe, expect, it } from "vitest";
import { AgentRunJobSchema, MemoryDreamJobSchema, TaskJobSchema } from "@fuse/contracts";
import { QUEUE_NAMES } from "./names";
import { QUEUE_OPTIONS } from "./config";

describe("queue configuration", () => {
  it("configures the task queue with retries, heartbeat and a dead-letter queue", () => {
    expect(QUEUE_OPTIONS[QUEUE_NAMES.taskExecute]).toMatchObject({
      policy: "short",
      retryLimit: 3,
      retryDelay: 15,
      retryBackoff: true,
      expireInSeconds: 3600,
      heartbeatSeconds: 30,
      deadLetter: QUEUE_NAMES.taskExecuteDlq,
      notify: true
    });
  });

  it("configures the agent-run queue", () => {
    expect(QUEUE_OPTIONS[QUEUE_NAMES.agentRun]).toMatchObject({
      policy: "short",
      retryLimit: 2,
      retryDelay: 10,
      expireInSeconds: 1800,
      heartbeatSeconds: 30,
      deadLetter: QUEUE_NAMES.agentRunDlq,
      notify: true
    });
  });

  it("configures the memory-dream queue with retries and a dead-letter queue", () => {
    expect(QUEUE_OPTIONS[QUEUE_NAMES.memoryDream]).toMatchObject({
      policy: "short",
      retryLimit: 2,
      retryDelay: 30,
      expireInSeconds: 3600,
      deadLetter: QUEUE_NAMES.memoryDreamDlq,
      notify: true
    });
  });

  it("configures the proactivity queue with retries and a dead-letter queue", () => {
    expect(QUEUE_OPTIONS[QUEUE_NAMES.proactivity]).toMatchObject({
      policy: "short",
      retryLimit: 2,
      retryDelay: 30,
      expireInSeconds: 3600,
      deadLetter: QUEUE_NAMES.proactivityDlq,
      notify: true
    });
  });

  it("rejects empty job payloads", () => {
    expect(TaskJobSchema.safeParse({ taskId: "" }).success).toBe(false);
    expect(AgentRunJobSchema.safeParse({ runId: "" }).success).toBe(false);
    expect(MemoryDreamJobSchema.safeParse({ dreamRunId: "" }).success).toBe(false);
    expect(TaskJobSchema.parse({ taskId: "task-1" })).toEqual({ taskId: "task-1" });
  });
});
