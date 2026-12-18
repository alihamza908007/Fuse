import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { skill: { findMany: vi.fn() } } }));

import { db } from "@fuse/database";
import { GET } from "./route";

function skillRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    slug: "skill-1",
    name: "Skill One",
    description: "A skill",
    version: "1.0.0",
    license: null,
    source: "BUILTIN",
    originPath: null,
    storagePath: null,
    allowedTools: ["tool-a"],
    metadata: null,
    permissions: null,
    enabled: true,
    contentHash: "hash-1",
    bundleHash: "bundle-1",
    _count: { usages: 2 },
    ...overrides
  };
}

describe("GET /api/v1/skills", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findMany).mockReset();
  });

  it("returns summaries without instructions and with the usage count", async () => {
    vi.mocked(db.skill.findMany).mockResolvedValue([skillRow()] as never);
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skills).toEqual([{
      id: "s1",
      slug: "skill-1",
      name: "Skill One",
      description: "A skill",
      version: "1.0.0",
      license: null,
      source: "BUILTIN",
      originPath: null,
      storagePath: null,
      allowedTools: ["tool-a"],
      metadata: null,
      permissions: null,
      enabled: true,
      contentHash: "hash-1",
      bundleHash: "bundle-1",
      usageCount: 2
    }]);
    expect(body.skills[0]).not.toHaveProperty("instructions");
    expect(db.skill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ _count: { select: { usages: true } } })
    }));
  });

  it("returns a sanitized 503 when the database fails", async () => {
    vi.mocked(db.skill.findMany).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } });
    expect(JSON.stringify(body)).not.toContain("55432");
    expect(logged).toHaveBeenCalled();
  });
});
