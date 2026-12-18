import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { skill: { findUnique: vi.fn() } } }));
vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));

import { db } from "@fuse/database";
import { enqueueExtensionsJob } from "@fuse/queue";
import { POST } from "./route";

function importRequest(): Request {
  return new Request("http://localhost:3210/api/v1/skills/import", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify({ skillId: "s1", bundleHash: "abc" })
  });
}

describe("POST /api/v1/skills/import", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset();
    vi.mocked(enqueueExtensionsJob).mockReset().mockResolvedValue("job-1");
  });

  it("rejects a non-external skill with 422", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "BUILTIN", bundleHash: "abc" } as never);
    const response = await POST(importRequest());
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: { code: "SKILL_NOT_AVAILABLE", message: "Only external skills can be imported." } });
    expect(enqueueExtensionsJob).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 when the database fails", async () => {
    vi.mocked(db.skill.findUnique).mockRejectedValue(new Error("Can't reach database server at `127.0.0.1:55432`"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await POST(importRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } });
    expect(logged).toHaveBeenCalled();
  });

  it("returns 503 when enqueueing the import job fails", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "EXTERNAL", bundleHash: "abc" } as never);
    vi.mocked(enqueueExtensionsJob).mockRejectedValue(new Error("queue down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await POST(importRequest());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "QUEUE_UNAVAILABLE", message: "Skill import could not be queued." } });
    expect(logged).toHaveBeenCalled();
  });
});
