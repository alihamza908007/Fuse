import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    conversationGroup: {
      findMany: vi.fn(),
      create: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { GET, POST } from "./route";

const ORIGIN = "http://127.0.0.1:3210";

function post(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/conversation-groups`, {
    method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("GET /api/v1/conversation-groups", () => {
  beforeEach(() => {
    vi.mocked(db.conversationGroup.findMany).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists groups ordered by name with conversation counts", async () => {
    const updatedAt = new Date("2026-12-28T10:00:00.000Z");
    vi.mocked(db.conversationGroup.findMany).mockResolvedValue([
      { id: "group-b", name: "Beta", updatedAt, _count: { conversations: 2 } },
      { id: "group-a", name: "Alpha", updatedAt, _count: { conversations: 0 } }
    ] as never);

    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { id: "group-b", name: "Beta", updatedAt: updatedAt.toISOString(), conversationCount: 2 },
      { id: "group-a", name: "Alpha", updatedAt: updatedAt.toISOString(), conversationCount: 0 }
    ]);
    expect(db.conversationGroup.findMany).toHaveBeenCalledWith({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        updatedAt: true,
        _count: { select: { conversations: true } }
      }
    });
  });

  it("returns a sanitized 503 when listing fails", async () => {
    vi.mocked(db.conversationGroup.findMany).mockRejectedValue(
      new Error("Can't reach database server at `127.0.0.1:55432`")
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "GROUP_LIST_FAILED", message: "Groups are temporarily unavailable." }
    });
    expect(JSON.stringify(body)).not.toContain("55432");
  });
});

describe("POST /api/v1/conversation-groups", () => {
  beforeEach(() => {
    vi.mocked(db.conversationGroup.create).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects cross-origin requests without creating a group", async () => {
    const response = await POST(post({ name: "Work" }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(db.conversationGroup.create).not.toHaveBeenCalled();
  });

  it("rejects malformed names and unexpected keys without writing", async () => {
    for (const body of [
      {},
      { name: "" },
      { name: "   " },
      { name: "x".repeat(61) },
      { name: 12 },
      { name: "Work", extra: true }
    ]) {
      const response = await POST(post(body));
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        error: { code: "INVALID_GROUP", message: "Group name must be between 1 and 60 characters." }
      });
    }
    expect(db.conversationGroup.create).not.toHaveBeenCalled();
  });

  it("trims and creates a group", async () => {
    const updatedAt = new Date("2026-12-28T11:00:00.000Z");
    vi.mocked(db.conversationGroup.create).mockResolvedValue({
      id: "group-1",
      name: "Work",
      updatedAt
    } as never);

    const response = await POST(post({ name: "  Work  " }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: "group-1",
      name: "Work",
      updatedAt: updatedAt.toISOString()
    });
    expect(db.conversationGroup.create).toHaveBeenCalledWith({
      data: { name: "Work" },
      select: { id: true, name: true, updatedAt: true }
    });
  });

  it("maps a unique constraint conflict to 409", async () => {
    vi.mocked(db.conversationGroup.create).mockRejectedValue({ code: "P2002" });
    const response = await POST(post({ name: "Work" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_EXISTS", message: "A group with this name already exists." }
    });
  });

  it("returns a sanitized 503 when saving fails", async () => {
    vi.mocked(db.conversationGroup.create).mockRejectedValue(new Error("database secret failure"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(post({ name: "Work" }));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "GROUP_SAVE_FAILED", message: "Could not save the group." }
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
