import { beforeEach, describe, expect, it, vi } from "vitest";

const { listApprovedRootsMock } = vi.hoisted(() => ({ listApprovedRootsMock: vi.fn() }));

vi.mock("@fuse/database", () => ({
  db: {},
  listApprovedRoots: listApprovedRootsMock
}));

import { GET } from "./route";

describe("GET /api/v1/settings/roots", () => {
  beforeEach(() => {
    listApprovedRootsMock.mockReset();
  });

  it("returns database metadata rows sorted by label without existence fields", async () => {
    listApprovedRootsMock.mockResolvedValue([
      {
        id: "root-b",
        path: "/b",
        label: "Beta",
        mode: "READ_WRITE",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T10:00:00.000Z")
      },
      {
        id: "root-a",
        path: "/a",
        label: "Alpha",
        mode: "READ_ONLY",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T09:00:00.000Z")
      }
    ]);

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual([
      { id: "root-a", path: "/a", label: "Alpha", mode: "READ_ONLY", updatedAt: "2026-12-21T09:00:00.000Z" },
      { id: "root-b", path: "/b", label: "Beta", mode: "READ_WRITE", updatedAt: "2026-12-21T10:00:00.000Z" }
    ]);
    expect(body.every((root: Record<string, unknown>) => !("exists" in root))).toBe(true);
  });
});
