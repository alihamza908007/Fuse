import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { skill: { findUnique: vi.fn() }, skillUsage: { findMany: vi.fn() } } }));

import { db } from "@fuse/database";
import { GET } from "./route";

function usageRow() {
  return {
    id: "u1",
    skillId: "s1",
    runId: "r1",
    taskId: null,
    matchedBy: "AUTO",
    outcome: "COMPLETED",
    durationMs: 120,
    createdAt: new Date()
  };
}

describe("GET /api/v1/skills/[id]/usage", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset();
    vi.mocked(db.skillUsage.findMany).mockReset();
  });

  it("returns recent usage rows for an existing skill", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1" } as never);
    vi.mocked(db.skillUsage.findMany).mockResolvedValue([usageRow()] as never);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/s1/usage"), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.usages[0]).toMatchObject({ id: "u1", skillId: "s1", runId: "r1", outcome: "COMPLETED" });
    expect(db.skillUsage.findMany).toHaveBeenCalledWith({ where: { skillId: "s1" }, orderBy: { createdAt: "desc" }, take: 50 });
  });

  it("returns 404 when the skill is missing", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue(null as never);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/missing/usage"), { params: Promise.resolve({ id: "missing" }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } });
  });

  it("returns a sanitized 503 when the database fails", async () => {
    vi.mocked(db.skill.findUnique).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/s1/usage"), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } });
    expect(logged).toHaveBeenCalled();
  });
});
