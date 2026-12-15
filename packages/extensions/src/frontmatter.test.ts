import { describe, expect, test } from "vitest";
import { parseSkillFrontmatter } from "./frontmatter";

const valid = `---
name: gitnexus-cli
description: "Use when the user needs GitNexus CLI commands"
version: 1.2.3
allowed-tools: "gitnexus, analyze"
---

# Body
`;

describe("parseSkillFrontmatter", () => {
  test("parses valid frontmatter", () => {
    const result = parseSkillFrontmatter(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.name).toBe("gitnexus-cli");
      expect(result.data.description).toBe("Use when the user needs GitNexus CLI commands");
      expect(result.data.version).toBe("1.2.3");
      expect(result.data.allowedTools).toEqual(["gitnexus", "analyze"]);
    }
  });

  test("rejects missing name", () => {
    const result = parseSkillFrontmatter("---\ndescription: x\n---\n");
    expect(result.ok).toBe(false);
  });

  test("rejects missing description", () => {
    const result = parseSkillFrontmatter("---\nname: x\n---\n");
    expect(result.ok).toBe(false);
  });

  test("rejects malformed yaml line", () => {
    const result = parseSkillFrontmatter("---\nname: x\nbad line\n---\n");
    expect(result.ok).toBe(false);
  });
});
