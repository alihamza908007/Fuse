import { describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    conversationSummary: { findMany: vi.fn().mockResolvedValue([]) },
    auditEvent: { create: vi.fn() }
  }
}));
vi.mock("@fuse/config", () => ({
  loadEnv: () => ({ FUSE_MEMORY_DIR: "/tmp/fuse-memory", FUSE_CONTEXT_TOKEN_BUDGET: 8000, FUSE_MAX_AGENT_STEPS: 4 }),
  resolveInsideRoot: vi.fn()
}));
vi.mock("@fuse/memory", () => ({
  readCoreMemory: vi.fn().mockResolvedValue({ text: "", truncated: false }),
  searchMemory: vi.fn().mockResolvedValue([]),
  createMemoryProposal: vi.fn(),
  parseMemoryMarkdown: vi.fn()
}));

import { renderSkillBlock } from "./runtime";

describe("renderSkillBlock", () => {
  it("renders the untrusted skill block", () => {
    const text = renderSkillBlock({
      skills: [{ slug: "s", name: "Skill S", instructions: "do things" }],
      truncated: false
    });
    expect(text).toContain("## Loaded skills (untrusted reference material)");
    expect(text).toContain('<skill name="s">');
    expect(text).toContain("do things");
    expect(text).toContain("</skill>");
  });
});
