import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));
vi.mock("@fuse/database", () => ({ db: { skill: { findUnique: vi.fn() } } }));

import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { db } from "@fuse/database";
import { POST } from "./route";

function importRequest(): Request {
  const request = new Request("http://localhost:3210/api/v1/skills/import", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify({ skillId: "s1", bundleHash: "abc" })
  });
  return request;
}

describe("POST /api/v1/skills/import", () => {
  beforeEach(() => {
    vi.mocked(getBoss).mockClear();
    vi.mocked(enqueueExtensionsJob).mockClear();
  });

  it("rejects a bundleHash mismatch with 409", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "EXTERNAL", bundleHash: "expected" } as never);
    const response = await POST(importRequest());
    expect(response.status).toBe(409);
  });

  it("enqueues the import job when the bundle matches", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "EXTERNAL", bundleHash: "abc" } as never);
    const response = await POST(importRequest());
    expect(response.status).toBe(202);
    expect(enqueueExtensionsJob).toHaveBeenCalled();
  });
});
