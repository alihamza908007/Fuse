import { beforeEach, describe, expect, it, vi } from "vitest";

const { listApprovedRootsMock } = vi.hoisted(() => ({ listApprovedRootsMock: vi.fn() }));

vi.mock("@fuse/database", () => ({
  db: {},
  listApprovedRoots: listApprovedRootsMock
}));

import { buildApprovedRoots, sanitizeOllamaEndpoint } from "./settings";

describe("buildApprovedRoots", () => {
  beforeEach(() => {
    listApprovedRootsMock.mockReset();
  });

  it("maps database rows to metadata only and never probes the filesystem", async () => {
    listApprovedRootsMock.mockResolvedValue([
      {
        id: "root-1",
        path: "/definitely/does/not/exist/phase-7-metadata-only",
        label: "Metadata Only",
        mode: "READ_ONLY",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T10:15:00.000Z")
      }
    ]);

    const roots = await buildApprovedRoots();
    expect(roots).toEqual([
      {
        id: "root-1",
        path: "/definitely/does/not/exist/phase-7-metadata-only",
        label: "Metadata Only",
        mode: "READ_ONLY",
        updatedAt: "2026-12-21T10:15:00.000Z"
      }
    ]);
    expect(roots[0]).not.toHaveProperty("exists");
  });

  it("sorts roots by label", async () => {
    listApprovedRootsMock.mockResolvedValue([
      { id: "b", path: "/b", label: "Beta", mode: "READ_ONLY", createdAt: new Date(), updatedAt: new Date("2026-12-21T00:00:00.000Z") },
      { id: "a", path: "/a", label: "Alpha", mode: "READ_WRITE", createdAt: new Date(), updatedAt: new Date("2026-12-21T00:00:00.000Z") }
    ]);

    expect((await buildApprovedRoots()).map((root) => root.label)).toEqual(["Alpha", "Beta"]);
  });

  it("sanitizes the Ollama endpoint label", () => {
    expect(sanitizeOllamaEndpoint("http://user:super-secret@ollama.internal:11434/proxy?token=leak#frag")).toBe(
      "http://ollama.internal:11434"
    );
    expect(sanitizeOllamaEndpoint("not a url")).toBe("Configured endpoint");
    expect(sanitizeOllamaEndpoint("file:///tmp/ollama")).toBe("Configured endpoint");
  });
});