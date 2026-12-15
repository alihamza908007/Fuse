import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/queue", () => ({ enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../../../../lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send: vi.fn() }) }));
vi.mock("@fuse/database", () => ({ db: { skill: { findUnique: vi.fn() } } }));

import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { db } from "@fuse/database";
import { PATCH } from "./route";

function patchRequest(id: string, enabled: boolean): Request {
  const request = new Request(`http://localhost:3210/api/v1/skills/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: "http://localhost:3210" },
    body: JSON.stringify({ enabled })
  });
  return request;
}

describe("PATCH /api/v1/skills/[id]", () => {
  beforeEach(() => {
    vi.mocked(getBoss).mockClear();
    vi.mocked(enqueueExtensionsJob).mockClear();
  });

  it("rejects external skills with 422", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "EXTERNAL" } as never);
    const response = await PATCH(patchRequest("s1", true), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(422);
    expect(enqueueExtensionsJob).not.toHaveBeenCalled();
  });

  it("enqueues skill_enable for an imported skill", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "IMPORTED" } as never);
    const response = await PATCH(patchRequest("s1", true), { params: Promise.resolve({ id: "s1" }) });
    expect(response.status).toBe(202);
    expect(enqueueExtensionsJob).toHaveBeenCalledWith(expect.anything(), { kind: "skill_enable", skillId: "s1" });
  });
});
