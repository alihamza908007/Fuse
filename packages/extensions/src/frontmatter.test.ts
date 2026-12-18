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

  test("parses CRLF frontmatter and returns the body separately", () => {
    const result = parseSkillFrontmatter("---\r\nname: CRLF Skill\r\ndescription: \"Handles windows newlines\"\r\n---\r\n\r\n# Body\r\n");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.name).toBe("CRLF Skill");
      expect(result.data.description).toBe("Handles windows newlines");
      expect(result.body).toBe("\n# Body\n");
    }
  });

  test("parses YAML-style allowed-tools lists and block metadata", () => {
    const result = parseSkillFrontmatter([
      "---",
      "name: Block Skill",
      "description: Supports block lists",
      "allowed-tools:",
      "  - search_memory",
      "  - read_memory",
      "metadata:",
      "  owner: local",
      "  reviewed: true",
      "---",
      "",
      "Body"
    ].join("\n"));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.allowedTools).toEqual(["search_memory", "read_memory"]);
      expect(result.data.metadata).toEqual({ owner: "local", reviewed: true });
      expect(result.body).toBe("\nBody");
    }
  });

  test("rejects non-object metadata", () => {
    const result = parseSkillFrontmatter("---\nname: x\ndescription: d\nmetadata: [1, 2]\n---\n");
    expect(result.ok).toBe(false);
  });
});
