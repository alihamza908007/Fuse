import { describe, expect, it } from "vitest";
import { selectExpiredArtifacts } from "./retention";

describe("selectExpiredArtifacts", () => {
  it("selects only non-deleted artifacts past expiry", () => {
    const now = new Date("2026-03-01");
    const selected = selectExpiredArtifacts(
      [
        { id: "a", taskId: "t", relativePath: "a.txt", size: 10, expiresAt: new Date("2026-01-01"), deletedAt: null },
        { id: "b", taskId: "t", relativePath: "b.txt", size: 20, expiresAt: null, deletedAt: null },
        { id: "c", taskId: "t", relativePath: "c.txt", size: 30, expiresAt: new Date("2026-01-01"), deletedAt: new Date("2026-02-01") }
      ],
      now
    );
    expect(selected.map((item) => item.id)).toEqual(["a"]);
  });
});
