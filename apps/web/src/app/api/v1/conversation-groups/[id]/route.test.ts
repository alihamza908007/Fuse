import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { tx } = vi.hoisted(() => ({
  tx: {
    conversationGroup: {
      findUnique: vi.fn(),
      delete: vi.fn()
    },
    conversation: {
      updateMany: vi.fn()
    }
  }
}));

vi.mock("@fuse/database", () => ({
  db: {
    conversationGroup: {
      update: vi.fn()
    },
    $transaction: vi.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  }
}));

import { db } from "@fuse/database";
import { DELETE, PATCH } from "./route";

const ORIGIN = "http://127.0.0.1:3210";

function request(method: "PATCH" | "DELETE", body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/conversation-groups/group-1`, {
    method,
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

const params = { params: Promise.resolve({ id: "group-1" }) };

describe("PATCH /api/v1/conversation-groups/[id]", () => {
  beforeEach(() => {
    vi.mocked(db.conversationGroup.update).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects cross-origin requests without updating", async () => {
    const response = await PATCH(request("PATCH", { name: "Projects" }, "http://evil.example"), params);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(db.conversationGroup.update).not.toHaveBeenCalled();
  });

  it("rejects malformed names and extra keys", async () => {
    for (const body of [{}, { name: "" }, { name: "  " }, { name: "x".repeat(61) }, { name: "Work", extra: 1 }]) {
      const response = await PATCH(request("PATCH", body), params);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_GROUP" } });
    }
    expect(db.conversationGroup.update).not.toHaveBeenCalled();
  });

  it("trims and renames a group", async () => {
    const updatedAt = new Date("2026-12-28T12:00:00.000Z");
    vi.mocked(db.conversationGroup.update).mockResolvedValue({
      id: "group-1",
      name: "Projects",
      updatedAt
    } as never);

    const response = await PATCH(request("PATCH", { name: " Projects " }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "group-1",
      name: "Projects",
      updatedAt: updatedAt.toISOString()
    });
    expect(db.conversationGroup.update).toHaveBeenCalledWith({
      where: { id: "group-1" },
      data: { name: "Projects" },
      select: { id: true, name: true, updatedAt: true }
    });
  });

  it("maps a missing group to 404", async () => {
    vi.mocked(db.conversationGroup.update).mockRejectedValue({ code: "P2025" });
    const response = await PATCH(request("PATCH", { name: "Projects" }), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_NOT_FOUND", message: "Group not found." }
    });
  });

  it("maps a duplicate name to 409", async () => {
    vi.mocked(db.conversationGroup.update).mockRejectedValue({ code: "P2002" });
    const response = await PATCH(request("PATCH", { name: "Projects" }), params);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_EXISTS", message: "A group with this name already exists." }
    });
  });

  it("returns a sanitized 503 when renaming fails", async () => {
    vi.mocked(db.conversationGroup.update).mockRejectedValue(new Error("database secret failure"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await PATCH(request("PATCH", { name: "Projects" }), params);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "GROUP_SAVE_FAILED", message: "Could not save the group." }
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});

describe("DELETE /api/v1/conversation-groups/[id]", () => {
  beforeEach(() => {
    tx.conversationGroup.findUnique.mockReset();
    tx.conversationGroup.delete.mockReset();
    tx.conversation.updateMany.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects cross-origin requests without opening a transaction", async () => {
    const response = await DELETE(request("DELETE", undefined, "http://evil.example"), params);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(tx.conversationGroup.findUnique).not.toHaveBeenCalled();
  });

  it("ungroups conversations before deleting the group", async () => {
    tx.conversationGroup.findUnique.mockResolvedValue({ id: "group-1" });
    tx.conversation.updateMany.mockResolvedValue({ count: 2 });
    tx.conversationGroup.delete.mockResolvedValue({ id: "group-1" });

    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ungroupedCount: 2 });
    expect(tx.conversation.updateMany).toHaveBeenCalledWith({
      where: { groupId: "group-1" },
      data: { groupId: null }
    });
    expect(tx.conversationGroup.delete).toHaveBeenCalledWith({ where: { id: "group-1" } });
    expect(tx.conversation.updateMany.mock.invocationCallOrder[0]!).toBeLessThan(
      tx.conversationGroup.delete.mock.invocationCallOrder[0]!
    );
  });

  it("returns 404 without ungrouping or deleting when the group is missing", async () => {
    tx.conversationGroup.findUnique.mockResolvedValue(null);

    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: "GROUP_NOT_FOUND", message: "Group not found." }
    });
    expect(tx.conversation.updateMany).not.toHaveBeenCalled();
    expect(tx.conversationGroup.delete).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 when the transaction fails", async () => {
    tx.conversationGroup.findUnique.mockResolvedValue({ id: "group-1" });
    tx.conversation.updateMany.mockRejectedValue(new Error("database secret failure"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "GROUP_DELETE_FAILED", message: "Could not delete the group." }
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
