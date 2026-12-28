import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    conversation: {
      findUnique: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn()
    },
    conversationGroup: {
      findUnique: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { DELETE, PATCH } from "./route";

const ORIGIN = "http://127.0.0.1:3210";
const params = { params: Promise.resolve({ id: "c1" }) };

function request(method: "PATCH" | "DELETE", body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/conversations/c1`, {
    method,
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

describe("PATCH /api/v1/conversations/[id]", () => {
  beforeEach(() => {
    vi.mocked(db.conversation.findUnique).mockReset().mockResolvedValue({ id: "c1" } as never);
    vi.mocked(db.conversation.update).mockReset();
    vi.mocked(db.conversationGroup.findUnique).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects cross-origin requests without reading or writing", async () => {
    const response = await PATCH(request("PATCH", { groupId: "group-1" }, "http://evil.example"), params);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(db.conversation.findUnique).not.toHaveBeenCalled();
    expect(db.conversation.update).not.toHaveBeenCalled();
  });

  it("rejects malformed payloads without writing", async () => {
    for (const body of [
      null,
      {},
      { groupId: "" },
      { groupId: "x".repeat(101) },
      { groupId: 1 },
      { groupId: "group-1", extra: true }
    ]) {
      const response = await PATCH(request("PATCH", body), params);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        error: { code: "INVALID_CONVERSATION", message: "Invalid conversation update." }
      });
    }
    expect(db.conversation.findUnique).not.toHaveBeenCalled();
    expect(db.conversation.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the conversation is missing", async () => {
    vi.mocked(db.conversation.findUnique).mockResolvedValue(null);
    const response = await PATCH(request("PATCH", { groupId: "group-1" }), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." }
    });
    expect(db.conversationGroup.findUnique).not.toHaveBeenCalled();
    expect(db.conversation.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the target group is missing", async () => {
    vi.mocked(db.conversationGroup.findUnique).mockResolvedValue(null);
    const response = await PATCH(request("PATCH", { groupId: "group-missing" }), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_NOT_FOUND", message: "Group not found." }
    });
    expect(db.conversationGroup.findUnique).toHaveBeenCalledWith({
      where: { id: "group-missing" },
      select: { id: true }
    });
    expect(db.conversation.update).not.toHaveBeenCalled();
  });

  it("ungroups a conversation without checking a group", async () => {
    vi.mocked(db.conversation.update).mockResolvedValue({ id: "c1", groupId: null } as never);
    const response = await PATCH(request("PATCH", { groupId: null }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "c1", groupId: null });
    expect(db.conversationGroup.findUnique).not.toHaveBeenCalled();
    expect(db.conversation.update).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: { groupId: null },
      select: { id: true, groupId: true }
    });
  });

  it("assigns a conversation to an existing group", async () => {
    vi.mocked(db.conversationGroup.findUnique).mockResolvedValue({ id: "group-1" } as never);
    vi.mocked(db.conversation.update).mockResolvedValue({ id: "c1", groupId: "group-1" } as never);
    const response = await PATCH(request("PATCH", { groupId: "group-1" }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "c1", groupId: "group-1" });
    expect(db.conversation.update).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: { groupId: "group-1" },
      select: { id: true, groupId: true }
    });
  });

  it("maps a concurrently deleted group foreign-key failure to 404", async () => {
    vi.mocked(db.conversationGroup.findUnique).mockResolvedValue({ id: "group-1" } as never);
    vi.mocked(db.conversation.update).mockRejectedValue({ code: "P2003" });
    const response = await PATCH(request("PATCH", { groupId: "group-1" }), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_NOT_FOUND", message: "Group not found." }
    });
  });

  it("returns a sanitized 503 when updating fails", async () => {
    vi.mocked(db.conversationGroup.findUnique).mockResolvedValue({ id: "group-1" } as never);
    vi.mocked(db.conversation.update).mockRejectedValue(new Error("database secret failure"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await PATCH(request("PATCH", { groupId: "group-1" }), params);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "CONVERSATION_UPDATE_FAILED", message: "Could not update this conversation." }
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});

describe("DELETE /api/v1/conversations/[id]", () => {
  beforeEach(() => {
    vi.mocked(db.conversation.findUnique).mockReset();
    vi.mocked(db.conversation.deleteMany).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects cross-origin requests without deleting", async () => {
    const response = await DELETE(request("DELETE", undefined, "http://evil.example"), params);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(db.conversation.findUnique).not.toHaveBeenCalled();
    expect(db.conversation.deleteMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the conversation is missing", async () => {
    vi.mocked(db.conversation.findUnique).mockResolvedValue(null);
    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." }
    });
    expect(db.conversation.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses to delete conversations with queued or live active runs", async () => {
    vi.mocked(db.conversation.findUnique).mockResolvedValue({
      id: "c1",
      runs: [{ status: "QUEUED", heartbeatAt: null }]
    } as never);
    let response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: "CONVERSATION_ACTIVE", message: "Stop the active run before deleting this conversation." }
    });

    vi.mocked(db.conversation.findUnique).mockResolvedValue({
      id: "c1",
      runs: [{ status: "RUNNING", heartbeatAt: new Date() }]
    } as never);
    response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "CONVERSATION_ACTIVE" } });
    expect(db.conversation.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes conversations with stale, completed or no runs", async () => {
    for (const runs of [
      [{ status: "RUNNING", heartbeatAt: new Date(Date.now() - 10 * 60_000) }],
      [{ status: "COMPLETED", heartbeatAt: new Date() }],
      []
    ]) {
      vi.mocked(db.conversation.findUnique).mockResolvedValue({ id: "c1", runs } as never);
      vi.mocked(db.conversation.deleteMany).mockResolvedValue({ count: 1 } as never);
      const response = await DELETE(request("DELETE"), params);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(db.conversation.deleteMany).toHaveBeenCalledWith({ where: { id: "c1" } });
    }
    expect(db.conversation.findUnique).toHaveBeenCalledWith({
      where: { id: "c1" },
      select: {
        id: true,
        runs: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true, heartbeatAt: true }
        }
      }
    });
  });

  it("returns a sanitized 503 when deleting fails", async () => {
    vi.mocked(db.conversation.findUnique).mockResolvedValue({ id: "c1", runs: [] } as never);
    vi.mocked(db.conversation.deleteMany).mockRejectedValue(new Error("database secret failure"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "CONVERSATION_DELETE_FAILED", message: "Could not delete this conversation." }
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
