import { describe, expect, it, vi } from "vitest";
import type { PgBoss } from "pg-boss";
import { enqueueAgentRun, enqueueTask } from "./client";

describe("enqueue helpers", () => {
  it("sends a task job with a singleton key and priority", async () => {
    const boss = { send: vi.fn().mockResolvedValue("job-1") } as unknown as PgBoss;
    await enqueueTask(boss, "task-1", 5);
    expect(boss.send).toHaveBeenCalledWith("task-execute", { taskId: "task-1" }, { singletonKey: "task-1", priority: 5 });
  });

  it("sends an agent-run job with a singleton key", async () => {
    const boss = { send: vi.fn().mockResolvedValue("job-2") } as unknown as PgBoss;
    await enqueueAgentRun(boss, "run-1");
    expect(boss.send).toHaveBeenCalledWith("agent-run", { runId: "run-1" }, { singletonKey: "run-1" });
  });
});
