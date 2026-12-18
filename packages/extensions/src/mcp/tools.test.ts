import { describe, expect, it } from "vitest";
import { buildExposedName, hashToolDefinition, sanitizeToolName, summarizeMcpToolResult } from "./tools";

describe("MCP tool helpers", () => {
  it("sanitizes tool names to [a-z0-9_]", () => {
    expect(sanitizeToolName("Read-File.v2")).toBe("read_file_v2");
    expect(sanitizeToolName("---")).toBe("tool");
  });

  it("builds deterministic exposed names with a suffix on collision or long names", () => {
    const first = buildExposedName("srv", "read_file");
    const second = buildExposedName("srv", "Read File");
    expect(first).toBe("mcp__srv__read_file");
    expect(second).toBe(first);
    const taken = new Set([first]);
    const collision = buildExposedName("srv", "read_file", taken);
    expect(collision).not.toBe(first);
    expect(collision.length).toBeLessThanOrEqual(64);
    const long = buildExposedName("server", "a".repeat(300));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toBe(buildExposedName("server", "a".repeat(300)));
  });

  it("sanitizes the server slug and keeps every exposed name within 64 characters", () => {
    expect(buildExposedName("My-Server", "read_file")).toBe("mcp__my_server__read_file");
    const longSlug = "a".repeat(80);
    const longName = buildExposedName(longSlug, "b".repeat(300));
    expect(longName.length).toBeLessThanOrEqual(64);
    expect(longName).toMatch(/^[a-z0-9_]+$/);
    expect(longName).toBe(buildExposedName(longSlug, "b".repeat(300)));
    const shortSlugLongName = buildExposedName("s", "c".repeat(300));
    expect(shortSlugLongName.length).toBeLessThanOrEqual(64);
    expect(shortSlugLongName).toMatch(/^[a-z0-9_]+$/);
  });

  it("hashes name, description and schema together", () => {
    const base = hashToolDefinition({ name: "x", description: "d", inputSchema: { type: "object", properties: {} } });
    expect(base).toBe(hashToolDefinition({ name: "x", description: "d", inputSchema: { type: "object", properties: {} } }));
    expect(base).not.toBe(hashToolDefinition({ name: "x", description: "changed", inputSchema: { type: "object", properties: {} } }));
  });

  it("summarizes text and non-text blocks and caps output at 12,000 characters", () => {
    expect(summarizeMcpToolResult({ content: [{ type: "text", text: "hello" }, { type: "image", data: "x" }] })).toBe("hello\n[image]");
    const huge = summarizeMcpToolResult({ content: [{ type: "text", text: "a".repeat(20_000) }] });
    expect(huge.length).toBeLessThanOrEqual(12_000 + 40);
    expect(huge).toContain("[MCP tool result truncated.]");
  });

  it("treats isError as a failed result", () => {
    expect(() => summarizeMcpToolResult({ content: [{ type: "text", text: "bad" }], isError: true })).toThrow("bad");
  });
});
