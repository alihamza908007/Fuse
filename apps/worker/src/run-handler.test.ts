import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { agentRun: { updateMany: vi.fn(), findUnique: vi.fn() } } }));
vi.mock("@fuse/agent", () => ({
  StaleClaimError: class extends Error {},
  proposeConversationMemories: vi.fn(),
  recordAgentRunEvent: vi.fn(),
  runAgentTurn: vi.fn(),
  saveConversationSummary: vi.fn()
}));
vi.mock("@fuse/tasks", () => ({ visibleBranch: vi.fn() }));
vi.mock("@fuse/queue", () => ({ AgentRunJobSchema: { parse: vi.fn() } }));
vi.mock("@fuse/config", () => ({ loadEnv: vi.fn(() => ({ FUSE_MEMORY_DIR: "/tmp/memory" })) }));
vi.mock("@fuse/extensions", () => ({
  resolveSkillsForText: vi.fn(),
  recordSkillUsage: vi.fn(),
  loadMcpToolsForRun: vi.fn()
}));

import { db } from "@fuse/database";
import { resolveSkillsForText, recordSkillUsage } from "@fuse/extensions";
import { failAgentRunFromDlq } from "./run-handler";

describe("failAgentRunFromDlq skill usage", () => {
  beforeEach(() => {
    vi.mocked(db.agentRun.updateMany).mockReset().mockResolvedValue({ count: 1 } as never);
    vi.mocked(db.agentRun.findUnique).mockReset();
    vi.mocked(resolveSkillsForText).mockReset();
    vi.mocked(recordSkillUsage).mockReset();
  });

  it("records FAILED usage for the resolved skills with duration from the run start", async () => {
    vi.mocked(db.agentRun.findUnique).mockResolvedValue({
      requestedSkills: ["skill-1"],
      startedAt: new Date(Date.now() - 5_000),
      userMessage: { content: "hello" }
    } as never);
    vi.mocked(resolveSkillsForText).mockResolvedValue({
      selected: [{ id: "skill-1", slug: "skill-1", name: "Skill One", matchedBy: "AUTO" }],
      ignoredRequestedSkills: [],
      context: { skills: [], truncated: false }
    } as never);
    const result = await failAgentRunFromDlq("run-1");
    expect(result).toBe(true);
    expect(resolveSkillsForText).toHaveBeenCalledWith("hello", {
      requestedSkills: ["skill-1"],
      memoryRoot: "/tmp/memory"
    });
    expect(recordSkillUsage).toHaveBeenCalledWith([expect.objectContaining({
      skillId: "skill-1",
      runId: "run-1",
      matchedBy: "AUTO",
      outcome: "FAILED"
    })]);
    const calls = (recordSkillUsage as ReturnType<typeof vi.fn>).mock.calls;
    const row = calls[0]?.[0]?.[0] as Record<string, unknown>;
    expect(row.durationMs).toBeGreaterThanOrEqual(4000);
    expect(row.taskId).toBeUndefined();
  });

  it("records no usage when no skills were selected", async () => {
    vi.mocked(db.agentRun.findUnique).mockResolvedValue({
      requestedSkills: [],
      startedAt: new Date(),
      userMessage: { content: "hello" }
    } as never);
    vi.mocked(resolveSkillsForText).mockResolvedValue({
      selected: [],
      ignoredRequestedSkills: [],
      context: { skills: [], truncated: false }
    } as never);
    const result = await failAgentRunFromDlq("run-1");
    expect(result).toBe(true);
    expect(recordSkillUsage).not.toHaveBeenCalled();
  });
});
