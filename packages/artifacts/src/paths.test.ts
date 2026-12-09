import { describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resolveArtifactPath } from "./paths";

async function tempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "fuse-artifacts-"));
}

describe("artifact path policy", () => {
  it("rejects traversal, absolute paths, NUL bytes and backslashes", async () => {
    const root = await tempWorkspace();
    await expect(resolveArtifactPath(root, "task1", "../escape.txt")).rejects.toThrow(/traversal|outside|absolute|invalid/i);
    await expect(resolveArtifactPath(root, "task1", "/etc/passwd")).rejects.toThrow(/absolute/i);
    await expect(resolveArtifactPath(root, "task1", "a\0b")).rejects.toThrow(/NUL/i);
    await expect(resolveArtifactPath(root, "task1", "a\\b.txt")).rejects.toThrow(/invalid|POSIX/i);
  });

  it("rejects an unsafe task id", async () => {
    const root = await tempWorkspace();
    await expect(resolveArtifactPath(root, "../evil", "a.txt")).rejects.toThrow(/safe identifier/i);
  });

  it("rejects a symlink escape", async () => {
    const root = await tempWorkspace();
    await fs.mkdir(path.join(root, "task1"), { recursive: true });
    await fs.symlink("/tmp", path.join(root, "task1", "link"));
    await expect(resolveArtifactPath(root, "task1", "link/x")).rejects.toThrow(/outside/i);
  });

  it("resolves a nested artifact inside the task root", async () => {
    const root = await tempWorkspace();
    const resolved = await resolveArtifactPath(root, "task1", "notes/a.txt");
    expect(resolved).toContain(path.join("task1", "notes", "a.txt"));
  });
});
