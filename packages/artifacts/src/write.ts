import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { resolveArtifactPath } from "./paths";

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export interface WriteArtifactFileInput {
  workspaceRoot: string;
  taskId: string;
  relativePath: string;
  content: string;
}

export interface WriteArtifactFileResult {
  absolutePath: string;
  relativePath: string;
  size: number;
  sha256: string;
  created: boolean;
}

const MAX_ARTIFACT_SIZE_BYTES = 1024 * 1024;

export async function writeArtifactFile(input: WriteArtifactFileInput): Promise<WriteArtifactFileResult> {
  const contentBytes = Buffer.from(input.content, "utf8");
  if (contentBytes.byteLength > MAX_ARTIFACT_SIZE_BYTES) {
    throw new Error("Artifact content exceeds the 1 MiB limit.");
  }

  const absolutePath = await resolveArtifactPath(input.workspaceRoot, input.taskId, input.relativePath);
  const digest = sha256(contentBytes);
  const parent = path.dirname(absolutePath);
  await mkdir(parent, { recursive: true, mode: 0o700 });

  try {
    const existing = await readFile(absolutePath);
    if (sha256(existing) === digest) {
      return { absolutePath, relativePath: input.relativePath, size: contentBytes.byteLength, sha256: digest, created: false };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const temporaryPath = path.join(parent, `.fuse-artifact-${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, contentBytes, { mode: 0o600, flag: "wx" });
    await rename(temporaryPath, absolutePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }

  return { absolutePath, relativePath: input.relativePath, size: contentBytes.byteLength, sha256: digest, created: true };
}
