import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: { skillUsage: { upsert: vi.fn() } }
}));

import { db } from "@fuse/database";
import { recordSkillUsage } from "./usage";

describe("recordSkillUsage", () => {
  beforeEach(() => {
    vi.mocked(db.skillUsage.upsert).mockReset().mockResolvedValue({} as never);
  });

  it("defaults unknown outcomes instead of claiming completion", async () => {
    await recordSkillUsage([{ skillId: "skill-1", runId: "run-1" }]);
    expect(db.skillUsage.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ outcome: "UNKNOWN", matchedBy: "AUTO" }),
      update: expect.objectContaining({ outcome: "UNKNOWN", matchedBy: "AUTO" })
    }));
  });

  it("swallows persistence failures", async () => {
    vi.mocked(db.skillUsage.upsert).mockRejectedValue(new Error("db unavailable"));
    await expect(recordSkillUsage([{ skillId: "skill-1", runId: "run-1" }])).resolves.toBeUndefined();
  });
});
