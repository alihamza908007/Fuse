import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { skill: { findUnique: vi.fn() } } }));
vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));

import { db } from "@fuse/database";
import { GET } from "./route";

function skillRow() {
  return {
    id: "s1",
    slug: "skill-1",
    name: "Skill One",
    description: "A skill",
    version: null,
    license: null,
    source: "BUILTIN",
    originPath: null,
    storagePath: null,
    instructions: "Do the thing.",
    allowedTools: [],
    metadata: null,
    permissions: null,
    enabled: true,
    contentHash: "hash-1",
    bundleHash: "bundle-1"
  };
}

describe("GET /api/v1/skills/[id]", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset();
  });

  it("returns the full skill with instructions, hashes and source", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue(skillRow() as never);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/s1"), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skill).toMatchObject({
      id: "s1",
      slug: "skill-1",
      instructions: "Do the thing.",
      contentHash: "hash-1",
      bundleHash: "bundle-1",
      source: "BUILTIN"
    });
  });

  it("returns 404 when the skill is missing", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue(null as never);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/s1"), { params: Promise.resolve({ id: "missing" }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } });
  });

  it("returns a sanitized 503 when the database fails", async () => {
    vi.mocked(db.skill.findUnique).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await GET(new Request("http://localhost:3210/api/v1/skills/s1"), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({ error: { code: "SKILL_UNAVAILABLE", message: "Skills are temporarily unavailable." } });
    expect(JSON.stringify(body)).not.toContain("55432");
    expect(logged).toHaveBeenCalled();
  });
});
