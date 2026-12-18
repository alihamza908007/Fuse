import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  agentRun: { create: vi.fn().mockResolvedValue({ id: "r1" }), update: vi.fn().mockResolvedValue({}) },
  agentRunEvent: { create: vi.fn().mockResolvedValue({}) },
  conversation: { update: vi.fn().mockResolvedValue({}) }
}));

vi.mock("@fuse/database", () => ({
  db: {
    skill: { findMany: vi.fn() },
    message: { findMany: vi.fn() },
    $transaction: vi.fn((fn) => fn(tx))
  }
}));
vi.mock("@fuse/queue", () => ({ enqueueAgentRun: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));

import { db } from "@fuse/database";
import { POST } from "./route";

function regenerateRequest(body: unknown): Request {
  return new Request("http://localhost:3210/api/v1/conversations/c1/regenerate", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify(body)
  });
}

describe("POST /api/v1/conversations/[id]/regenerate with skills", () => {
  beforeEach(() => {
    vi.mocked(db.message.findMany).mockReset().mockResolvedValue([
      { id: "m1", role: "USER" },
      { id: "m2", role: "ASSISTANT" }
    ] as never);
    vi.mocked(db.skill.findMany).mockReset().mockResolvedValue([{ slug: "builtin-1" }] as never);
  });

  it("stores only the selected skills on the regenerated run and reports the rest", async () => {
    const response = await POST(regenerateRequest({ messageId: "m2", skills: ["builtin-1", "ghost"] }), { params: Promise.resolve({ id: "c1" }) });
    expect(response.status).toBe(202);
    expect(tx.agentRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requestedSkills: ["builtin-1"] })
    }));
    expect(tx.agentRunEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: "skill.selection_ignored", data: expect.objectContaining({ slugs: ["ghost"] }) })
    });
  });

  it("rejects more than 10 skills", async () => {
    const response = await POST(regenerateRequest({ messageId: "m2", skills: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] }), { params: Promise.resolve({ id: "c1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "A messageId is required." });
  });
});
