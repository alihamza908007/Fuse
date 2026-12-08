import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, afterEach, vi } from "vitest";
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

  it("defaults artifact retention to 30 days and approval TTL to 24 hours", () => {
    const env = loadEnv({ DATABASE_URL: "postgresql://fuse:secret@127.0.0.1:55432/fuse" });
    expect(env.FUSE_ARTIFACT_RETENTION_DAYS).toBe(30);
    expect(env.FUSE_APPROVAL_TTL_HOURS).toBe(24);
  });

  it("rejects negative retention and zero TTL", () => {
    expect(() => loadEnv({ DATABASE_URL: "x", FUSE_ARTIFACT_RETENTION_DAYS: "-1" })).toThrow(/FUSE_ARTIFACT_RETENTION_DAYS/);
    expect(() => loadEnv({ DATABASE_URL: "x", FUSE_APPROVAL_TTL_HOURS: "0" })).toThrow(/FUSE_APPROVAL_TTL_HOURS/);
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

  it("expands a tilde-prefixed root", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "fuse-home-"));
    vi.stubEnv("HOME", home);
    const root = path.join(home, "Desktop", "Fuse-Memory");
    await mkdir(root, { recursive: true });
    await expect(resolveInsideRoot(path.join("~", "Desktop", "Fuse-Memory"), "memory/note.md")).resolves.toContain(
      "memory/note.md"
    );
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
