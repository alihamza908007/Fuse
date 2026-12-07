import { describe, expect, it } from "vitest";
import { chunkMarkdown, parseMemoryMarkdown, serializeMemoryMarkdown } from "./markdown";

const sample = `---
id: mem_project_fuse
type: project
title: FUSE
created: 2026-12-07T08:00:00+05:00
tags: [agent, local]
importance: 0.8
sensitivity: normal
status: active
sources: []
---

# FUSE

Build a local-first agent.

## Decisions

Use PostgreSQL and pgvector.
`;

describe("managed Markdown", () => {
  it("parses and normalizes frontmatter metadata", () => {
    const parsed = parseMemoryMarkdown("memory/projects/fuse.md", sample);
    expect(parsed.frontmatter.type).toBe("project");
    expect(parsed.frontmatter.sensitivity).toBe("normal");
    expect(parsed.body).toContain("Build a local-first agent.");
    expect(parsed.hash).toHaveLength(64);
  });

  it("serializes frontmatter without changing its meaning", () => {
    const parsed = parseMemoryMarkdown("memory/projects/fuse.md", sample);
    const reparsed = parseMemoryMarkdown("memory/projects/fuse.md", serializeMemoryMarkdown(parsed.frontmatter, parsed.body));
    expect(reparsed.frontmatter.title).toBe("FUSE");
    expect(reparsed.body).toContain("Use PostgreSQL and pgvector.");
  });

  it("chunks on headings and preserves absolute Markdown line ranges", () => {
    const parsed = parseMemoryMarkdown("memory/projects/fuse.md", sample);
    const chunks = chunkMarkdown(parsed.body, 100, parsed.bodyStartLine - 1);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]?.headingPath).toEqual(["FUSE"]);
    expect(chunks[0]?.startLine).toBe(17);
    expect(chunks.at(-1)?.headingPath).toEqual(["FUSE", "Decisions"]);
  });

  it("rejects malformed or missing frontmatter", () => {
    expect(() => parseMemoryMarkdown("note.md", "Plain text" )).toThrow(/frontmatter/i);
    expect(() => parseMemoryMarkdown("note.md", "---\nimportance: too-much\n---\nBody")).toThrow(/frontmatter/i);
  });
});
