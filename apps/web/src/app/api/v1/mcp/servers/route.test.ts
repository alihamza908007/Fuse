import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { mcpServer: { findMany: vi.fn() } } }));
vi.mock("@fuse/extensions", () => ({
  createMcpServer: vi.fn(),
  redactedServerForResponse: vi.fn((server) => server)
}));

import { db } from "@fuse/database";
import { GET } from "./route";

describe("GET /api/v1/mcp/servers", () => {
  beforeEach(() => {
    vi.mocked(db.mcpServer.findMany).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists servers with redacted responses", async () => {
    vi.mocked(db.mcpServer.findMany).mockResolvedValue([{ id: "s1", tools: [] }] as never);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ servers: [{ id: "s1", tools: [] }] });
  });

  it("returns a sanitized 503 when the database is unreachable", async () => {
    vi.mocked(db.mcpServer.findMany).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "MCP_UNAVAILABLE", message: "MCP servers are temporarily unavailable." }
    });
    expect(JSON.stringify(body)).not.toContain("55432");
  });
});
