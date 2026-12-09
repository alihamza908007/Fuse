import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { writeArtifactFile } from "./write";

async function tempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "fuse-artifacts-"));
}

describe("writeArtifactFile", () => {
  it("writes content atomically with a checksum", async () => {
    const root = await tempWorkspace();
    const result = await writeArtifactFile({ workspaceRoot: root, taskId: "task1", relativePath: "notes/a.txt", content: "hello" });
    expect(result.size).toBe(5);
    expect(result.sha256).toBe(createHash("sha256").update("hello").digest("hex"));
    expect(await fs.readFile(result.absolutePath, "utf8")).toBe("hello");
    expect(result.created).toBe(true);
  });

  it("treats an identical rewrite as a no-op", async () => {
    const root = await tempWorkspace();
    await writeArtifactFile({ workspaceRoot: root, taskId: "task1", relativePath: "a.txt", content: "hello" });
    const again = await writeArtifactFile({ workspaceRoot: root, taskId: "task1", relativePath: "a.txt", content: "hello" });
    expect(again.created).toBe(false);
  });

  it("rejects content over 1 MiB", async () => {
    const root = await tempWorkspace();
    await expect(
      writeArtifactFile({ workspaceRoot: root, taskId: "task1", relativePath: "big.txt", content: "x".repeat(1024 * 1024 + 1) })
    ).rejects.toThrow(/1 MiB/);
  });
});
