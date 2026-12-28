import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { conversation: { findMany: vi.fn() } } }));

import { db } from "@fuse/database";
import { GET } from "./route";

function conversation(
  id: string,
  runs: Array<{ status: string; heartbeatAt: Date | null }>,
  groupId: string | null = null
) {
  return {
    id,
    title: id,
    pinned: false,
    groupId,
    updatedAt: new Date(),
    _count: { messages: 0 },
    runs
  };
}

describe("GET /api/v1/conversations", () => {
  beforeEach(() => {
    vi.mocked(db.conversation.findMany).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("derives the active flag from the latest run and omits run details", async () => {
    const now = Date.now();
    vi.mocked(db.conversation.findMany).mockResolvedValue([
      conversation("completed", [{ status: "COMPLETED", heartbeatAt: new Date(now) }], "group-1"),
      conversation("live", [{ status: "RUNNING", heartbeatAt: new Date(now) }]),
      conversation("stale", [{ status: "RUNNING", heartbeatAt: new Date(now - 10 * 60_000) }]),
      conversation("queued", [{ status: "QUEUED", heartbeatAt: null }]),
      conversation("empty", [])
    ] as never);

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json() as Array<{ id: string; active: boolean; groupId: string | null; runs?: unknown }>;
    expect(body.map((item) => [item.id, item.active])).toEqual([
      ["completed", false],
      ["live", true],
      ["stale", false],
      ["queued", true],
      ["empty", false]
    ]);
    expect(body.map((item) => item.groupId)).toEqual(["group-1", null, null, null, null]);
    expect(body.every((item) => item.runs === undefined)).toBe(true);
    expect(db.conversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        groupId: true,
        runs: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, heartbeatAt: true } }
      })
    }));
  });

  it("returns a sanitized 503 when the database is unreachable", async () => {
    vi.mocked(db.conversation.findMany).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "CONVERSATIONS_UNAVAILABLE", message: "Conversations are temporarily unavailable." }
    });
    expect(JSON.stringify(body)).not.toContain("55432");
  });
});
