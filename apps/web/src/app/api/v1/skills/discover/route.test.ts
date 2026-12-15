import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/queue", () => ({
  enqueueExtensionsJob: vi.fn().mockResolvedValue("job-1")
}));
vi.mock("../../../../../lib/queue", () => ({
  getBoss: vi.fn().mockResolvedValue({ send: vi.fn() })
}));

import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { POST } from "./route";

function discoverRequest(): Request {
  const request = new Request("http://localhost:3210/api/v1/skills/discover", { method: "POST" });
  request.headers.set("origin", "http://localhost:3210");
  return request;
}

describe("POST /api/v1/skills/discover", () => {
  beforeEach(() => {
    vi.mocked(getBoss).mockClear();
    vi.mocked(enqueueExtensionsJob).mockClear();
  });

  it("enqueues a skills_discover job without filesystem work", async () => {
    const response = await POST(discoverRequest());
    expect(response.status).toBe(202);
    expect(await getBoss()).toBeTruthy();
    expect(enqueueExtensionsJob).toHaveBeenCalledWith(expect.anything(), { kind: "skills_discover" });
  });
});
