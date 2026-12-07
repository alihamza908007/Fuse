import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "./env";
import { resolveInsideRoot } from "./paths";
import { redact } from "./redact";

describe("loadEnv", () => {
  it("applies defaults without inventing a database URL", () => {
    const env = loadEnv({ DATABASE_URL: "postgresql://fuse:secret@127.0.0.1:55432/fuse" });
    expect(env.FUSE_MEMORY_DIR.endsWith("Desktop/Fuse-Memory")).toBe(true);
    expect(env.FUSE_WEB_PORT).toBe(3210);
    expect(env.OLLAMA_BASE_URL).toBe("http://127.0.0.1:11434");
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });
});

describe("resolveInsideRoot", () => {
  it("rejects traversal and symlink escape", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "fuse-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "fuse-outside-"));
    await writeFile(path.join(outside, "secret.txt"), "nope");
    await mkdir(path.join(root, "memory"));
    await symlink(outside, path.join(root, "memory", "escape"));

    await expect(resolveInsideRoot(root, "../secret.txt")).rejects.toThrow(/outside/i);
    await expect(resolveInsideRoot(root, "memory/escape/secret.txt")).rejects.toThrow(/outside/i);
    await expect(resolveInsideRoot(root, "memory/note.md")).resolves.toContain("memory/note.md");
  });
});

describe("redact", () => {
  it("removes secret-looking keys and values", () => {
    expect(redact({ password: "hunter2", token: "abc", nested: { apiKey: "xyz" } })).toEqual({
      password: "[REDACTED]",
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]" }
    });
  });
});
