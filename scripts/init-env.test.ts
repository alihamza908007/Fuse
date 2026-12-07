import { describe, expect, it } from "vitest";
import { renderEnv, selectPort } from "./init-env";

describe("renderEnv", () => {
  it("renders a valid local database URL and never includes a hardcoded password", () => {
    const rendered = renderEnv({
      password: "generated-password",
      port: 55432,
      memoryDir: "/Users/bob/Desktop/Fuse-Memory",
      workspaceDir: "/Users/bob/Desktop/Fuse-Workspace"
    });

    expect(rendered).toContain("FUSE_DB_PASSWORD=generated-password");
    expect(rendered).toContain("FUSE_DB_PORT=55432");
    expect(rendered).toContain(
      "DATABASE_URL=postgresql://fuse:generated-password@127.0.0.1:55432/fuse"
    );
    expect(rendered).not.toContain("hunter2");
  });
});

describe("selectPort", () => {
  it("skips an occupied port instead of assuming the default is free", async () => {
    const occupied = new Set([55432]);
    const port = await selectPort({
      start: 55432,
      isFree: async (candidate) => !occupied.has(candidate)
    });
    expect(port).toBe(55433);
  });
});
