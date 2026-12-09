import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { resolveArtifactPath } from "./paths";

export const MAX_ARTIFACT_BYTES = 1024 * 1024;

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export interface WriteArtifactInput {
  workspaceRoot: string;
  taskId: string;
  relativePath: string;
  content: string;
}

export interface WriteArtifactResult {
  absolutePath: string;
  relativePath: string;
  size: number;
  sha256: string;
  created: boolean;
}

export async function writeArtifactFile(input: WriteArtifactInput): Promise<WriteArtifactResult> {
  const size = Buffer.byteLength(input.content, "utf8");
  if (size > MAX_ARTIFACT_BYTES) throw new Error("Artifacts are limited to 1 MiB of content.");
  const absolutePath = await resolveArtifactPath(input.workspaceRoot, input.taskId, input.relativePath);
  const digest = sha256(input.content);
  await mkdir(path.dirname(absolutePath), { recursive: true, mode: 0o700 });
  const existing = await readFile(absolutePath).then(
    (buffer) => ({ exists: true, digest: sha256(buffer) }),
    () => ({ exists: false, digest: "" })
  );
  if (existing.exists && existing.digest === digest) {
    return { absolutePath, relativePath: input.relativePath, size, sha256: digest, created: false };
  }
  const tempPath = `${absolutePath}.tmp-${randomUUID()}`;
  await writeFile(tempPath, input.content, { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, absolutePath);
  const written = await stat(absolutePath);
  return { absolutePath, relativePath: input.relativePath, size: written.size, sha256: digest, created: true };
}
