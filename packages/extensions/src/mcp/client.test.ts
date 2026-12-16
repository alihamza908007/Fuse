import { describe, expect, it, vi } from "vitest";
import { MCP_MAX_DISCOVERY_PAGES, listToolsPaginated } from "./client";

describe("paginated MCP discovery", () => {
  it("follows cursors to completion", async () => {
    const listTools = vi
      .fn()
      .mockResolvedValueOnce({ tools: [{ name: "a", inputSchema: { type: "object" } }], nextCursor: "c1" })
      .mockResolvedValueOnce({ tools: [{ name: "b", inputSchema: { type: "object" } }] });
    const result = await listToolsPaginated({ listTools } as never);
    expect(result.toolsComplete).toBe(true);
    expect(result.tools.map((tool) => tool.name)).toEqual(["a", "b"]);
    expect(result.pages).toBe(2);
  });

  it("marks discovery incomplete on a repeated cursor without dropping prior tools", async () => {
    const listTools = vi
      .fn()
      .mockResolvedValueOnce({ tools: [{ name: "a" }], nextCursor: "repeat" })
      .mockResolvedValueOnce({ tools: [{ name: "b" }], nextCursor: "repeat" });
    const result = await listToolsPaginated({ listTools } as never);
    expect(result.toolsComplete).toBe(false);
    expect(result.reason).toContain("repeated pagination cursor");
    expect(result.tools.map((tool) => tool.name)).toEqual(["a", "b"]);
  });

  it("stops at the page cap and reports an incomplete listing", async () => {
    const listTools = vi.fn().mockImplementation(async (params?: { cursor?: string }) => ({
      tools: [{ name: `tool-${params?.cursor ?? "start"}` }],
      nextCursor: `${params?.cursor ?? "start"}-next`
    }));
    const result = await listToolsPaginated({ listTools } as never);
    expect(result.toolsComplete).toBe(false);
    expect(result.pages).toBe(MCP_MAX_DISCOVERY_PAGES);
    expect(result.reason).toContain(`${MCP_MAX_DISCOVERY_PAGES} pages`);
  });
});
