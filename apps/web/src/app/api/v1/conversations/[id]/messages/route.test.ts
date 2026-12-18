import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  message: { create: vi.fn().mockResolvedValue({ id: "m1" }) },
  agentRun: { create: vi.fn().mockResolvedValue({ id: "r1" }), update: vi.fn().mockResolvedValue({}) },
  agentRunEvent: { create: vi.fn().mockResolvedValue({}) },
  conversation: { update: vi.fn().mockResolvedValue({}) }
}));

vi.mock("@fuse/database", () => ({
  db: {
    skill: { findMany: vi.fn() },
    conversation: { findUnique: vi.fn() },
    $transaction: vi.fn((fn) => fn(tx))
  }
}));
vi.mock("@fuse/queue", () => ({ enqueueAgentRun: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));

import { db } from "@fuse/database";
import { POST } from "./route";

function messageRequest(body: unknown): Request {
  return new Request("http://localhost:3210/api/v1/conversations/c1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify(body)
  });
}

describe("POST /api/v1/conversations/[id]/messages with skills", () => {
  beforeEach(() => {
    vi.mocked(db.conversation.findUnique).mockReset().mockResolvedValue({ id: "c1", title: "t", _count: { messages: 1 } } as never);
    vi.mocked(db.skill.findMany).mockReset().mockResolvedValue([{ slug: "builtin-1" }] as never);
  });

  it("stores only the selected skills on the run and records a selection_ignored event for the rest", async () => {
    const response = await POST(messageRequest({ content: "hello", skills: ["builtin-1", "disabled-1", "ghost", "builtin-1"] }), { params: Promise.resolve({ id: "c1" }) });
    expect(response.status).toBe(202);
    expect(tx.agentRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requestedSkills: ["builtin-1"] })
    }));
    expect(tx.agentRunEvent.create).toHaveBeenCalledWith({
      data: { runId: "r1", sequence: 1, type: "skill.selection_ignored", data: { slugs: ["disabled-1", "ghost"] } }
    });
    expect(tx.agentRun.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { eventSequence: 1 } });
  });

  it("does not record a selection_ignored event when every slug is selected", async () => {
    const response = await POST(messageRequest({ content: "hello", skills: ["builtin-1"] }), { params: Promise.resolve({ id: "c1" }) });
    expect(response.status).toBe(202);
    expect(tx.agentRunEvent.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid skills array with the existing message error", async () => {
    const response = await POST(messageRequest({ content: "hello", skills: ["ok", "ok2", "ok3", "ok4", "ok5", "ok6", "ok7", "ok8", "ok9", "ok10", "ok11"] }), { params: Promise.resolve({ id: "c1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "Message must contain between 1 and 20,000 characters." });
  });
});
