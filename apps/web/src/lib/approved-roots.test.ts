import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ApprovedRootError, resolveApprovedRootPath } from "./approved-roots";

const created: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-root-"));
  created.push(dir);
  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("resolveApprovedRootPath", () => {
  it("rejects empty, relative and NUL paths", async () => {
    await expect(resolveApprovedRootPath("")).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
    await expect(resolveApprovedRootPath("relative/path")).rejects.toBeInstanceOf(ApprovedRootError);
    await expect(resolveApprovedRootPath("/tmp/bad\0path")).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
  });

  it("rejects missing paths and regular files", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "file.txt");
    await fs.writeFile(file, "x");
    await expect(resolveApprovedRootPath(path.join(dir, "missing"))).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
    await expect(resolveApprovedRootPath(file)).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
  });

  it("rejects the filesystem root and the home directory", async () => {
    await expect(resolveApprovedRootPath("/")).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
    await expect(resolveApprovedRootPath(os.homedir())).rejects.toMatchObject({ code: "INVALID_ROOT_PATH" });
  });

  it("returns the canonical real path for an existing directory", async () => {
    const dir = await tempDir();
    const expected = await fs.realpath(dir);
    await expect(resolveApprovedRootPath(dir)).resolves.toBe(expected);
  });

  it("canonicalizes a symlink to its real target", async () => {
    const target = await tempDir();
    const linkParent = await tempDir();
    const link = path.join(linkParent, "link");
    await fs.symlink(target, link);
    const expected = await fs.realpath(target);
    await expect(resolveApprovedRootPath(link)).resolves.toBe(expected);
  });
});
