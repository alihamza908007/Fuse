import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { mcpServer: { findUnique: vi.fn() } } }));
vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn() }));
vi.mock("../../../../../../../lib/queue", () => ({ getBoss: vi.fn(async () => ({})) }));
vi.mock("../../../../../../../lib/local-origin", () => ({ isSameOriginMutation: vi.fn(() => true) }));

import { db } from "@fuse/database";
import { enqueueExtensionsJob } from "@fuse/queue";
import { POST } from "./route";

const params = { params: Promise.resolve({ id: "srv-1" }) };

function request(): Request {
  return new Request("http://127.0.0.1:3210/api/v1/mcp/servers/srv-1/test", { method: "POST" });
}

describe("POST /api/v1/mcp/servers/[id]/test", () => {
  beforeEach(() => {
    vi.mocked(db.mcpServer.findUnique).mockReset();
    vi.mocked(enqueueExtensionsJob).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 404 when the server is missing", async () => {
    vi.mocked(db.mcpServer.findUnique).mockResolvedValue(null);
    const response = await POST(request(), params);
    expect(response.status).toBe(404);
  });

  it("returns 409 AUTHORIZATION_REQUIRED when the server is not authorized", async () => {
    vi.mocked(db.mcpServer.findUnique).mockResolvedValue({ id: "srv-1", authorizedAt: null, revision: 1, configHash: "h" } as never);
    const response = await POST(request(), params);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "AUTHORIZATION_REQUIRED" } });
    expect(enqueueExtensionsJob).not.toHaveBeenCalled();
  });

  it("enqueues a test job bound to the current revision and config hash", async () => {
    vi.mocked(db.mcpServer.findUnique).mockResolvedValue({ id: "srv-1", authorizedAt: new Date(), revision: 3, configHash: "hash-3" } as never);
    const response = await POST(request(), params);
    expect(response.status).toBe(202);
    expect(enqueueExtensionsJob).toHaveBeenCalledWith(expect.anything(), {
      kind: "mcp_test",
      serverId: "srv-1",
      revision: 3,
      configHash: "hash-3"
    });
  });

  it("returns a sanitized 503 when the database lookup fails", async () => {
    vi.mocked(db.mcpServer.findUnique).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await POST(request(), params);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "MCP_UNAVAILABLE", message: "MCP servers are temporarily unavailable." }
    });
    expect(JSON.stringify(body)).not.toContain("55432");
  });

  it("returns a sanitized 503 when the queue is unavailable", async () => {
    vi.mocked(db.mcpServer.findUnique).mockResolvedValue({ id: "srv-1", authorizedAt: new Date(), revision: 3, configHash: "hash-3" } as never);
    vi.mocked(enqueueExtensionsJob).mockRejectedValue(new Error("queue down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await POST(request(), params);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: { code: "QUEUE_UNAVAILABLE", message: "MCP test could not be queued." }
    });
  });
});
