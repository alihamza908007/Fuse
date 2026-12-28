import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    conversation: {
      findMany: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { GET } from "./route";

describe("GET /api/v1/conversations/search", () => {
  beforeEach(() => {
    vi.mocked(db.conversation.findMany).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("selects and returns groupId for matching conversations", async () => {
    const updatedAt = new Date("2026-12-28T12:00:00.000Z");
    vi.mocked(db.conversation.findMany).mockResolvedValue([
      {
        id: "chat-a",
        title: "Chat A",
        pinned: false,
        groupId: "group-work",
        updatedAt,
        _count: { messages: 1 },
        runs: []
      }
    ] as never);

    const response = await GET(new Request("http://127.0.0.1:3210/api/v1/conversations/search?q=chat"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      {
        id: "chat-a",
        title: "Chat A",
        pinned: false,
        groupId: "group-work",
        updatedAt: updatedAt.toISOString(),
        _count: { messages: 1 },
        active: false
      }
    ]);
    expect(db.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ groupId: true })
      })
    );
  });
});
