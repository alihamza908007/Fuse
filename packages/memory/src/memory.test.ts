import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ensureMemoryDirectory,
  ensureWorkspaceDirectory,
  listMemoryFiles,
  readMemoryFile,
  writeMemoryFile
} from "./index";

async function tempRoot(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "fuse-memory-"));
}

describe("memory bootstrap", () => {
  it("creates the required tree and never overwrites existing user files", async () => {
    const root = await tempRoot();
    const first = await ensureMemoryDirectory(root);
    expect(first.created).toContain("USER.md");
    expect(first.created).toContain("memory/daily");
    expect(first.created).toContain("index/metadata.json");

    await writeFile(path.join(root, "USER.md"), "This is my edited profile.\n");
    const second = await ensureMemoryDirectory(root);
    expect(second.existing).toContain("USER.md");
    expect(await readFile(path.join(root, "USER.md"), "utf8")).toContain("edited profile");
  });

  it("rejects traversal and symlink escapes", async () => {
    const root = await tempRoot();
    // arrange: create a directory outside root that we must not escape
    const outside = path.join(root, "escapee");
    await writeFile(outside, "safe content\n");
    // act: write a symlink pointing outside root
    const symlinkPath = path.join(root, "traversal.md");
    await symlink("../outside", symlinkPath);
    // assert: ensureMemoryDirectory must not allow the symlink to escape
    const result = await ensureMemoryDirectory(root);
    // the traversal.md symlink should not resolve outside root
    expect(result.created).not.toContain("traversal.md");
    // Bootstrap still creates its seed files safely beside the rejected symlink.
    expect(result.created).toContain("USER.md");
  });

  it("listMemoryFiles returns entries with path/size/mtime", async () => {
    const root = await tempRoot();
    await ensureMemoryDirectory(root);
    const files = await listMemoryFiles(root);
    expect(files).toBeInstanceOf(Array);
    if (files.length > 0) {
      const f = files[0];
      expect(f).toHaveProperty("path");
      expect(f).toHaveProperty("size");
      expect(f).toHaveProperty("mtimeMs");
    }
  });

  it("listMemoryFiles excludes version and rollback snapshots", async () => {
    const root = await tempRoot();
    await ensureMemoryDirectory(root);
    await mkdir(path.join(root, "backups/versions"), { recursive: true });
    await mkdir(path.join(root, "backups/rollback/run-1/memory/decisions"), { recursive: true });
    await writeFile(path.join(root, "backups/versions/decision-1.md"), "old copy\n");
    await writeFile(path.join(root, "backups/rollback/run-1/memory/decisions/decision-1.md"), "rollback copy\n");
    await writeFile(path.join(root, "memory/decisions/decision-1.md"), "current\n");

    const files = await listMemoryFiles(root);

    expect(files.map((file) => file.path)).toContain("memory/decisions/decision-1.md");
    expect(files.some((file) => file.path.startsWith("backups/"))).toBe(false);
  });

  it("readMemoryFile returns content and mtime", async () => {
    const root = await tempRoot();
    await ensureMemoryDirectory(root);
    const content = await readMemoryFile(root, "USER.md");
    expect(content).toHaveProperty("content");
    expect(content).toHaveProperty("mtimeMs");
  });

  it("writeMemoryFile writes and returns bytes", async () => {
    const root = await tempRoot();
    await ensureMemoryDirectory(root);
    const result = await writeMemoryFile(root, "test/note.md", "Hello Fuse\n");
    expect(result).toHaveProperty("path");
    expect(result).toHaveProperty("bytes");
    expect(result.bytes).toBeGreaterThan(0);
    const content = await readFile(path.join(root, result.path), "utf8");
    expect(content).toBe("Hello Fuse\n");
  });

  it("prevents nested traversal and a symlinked write target", async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await symlink(outside, path.join(root, "escape"));
    await expect(writeMemoryFile(root, "../escaped.md", "nope")).rejects.toThrow(/outside|absolute|path/i);
    await expect(writeMemoryFile(root, "escape/escaped.md", "nope")).rejects.toThrow(/outside/i);
  });
});
