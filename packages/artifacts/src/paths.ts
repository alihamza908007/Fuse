import { mkdir, realpath } from "node:fs/promises";
import * as path from "node:path";
import { resolveInsideRoot } from "@fuse/config";

const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

function normalizeRelativePath(relativePath: string): string {
  if (relativePath.includes("\0")) throw new Error("Artifact paths must not contain NUL bytes.");
  if (path.isAbsolute(relativePath)) throw new Error("Artifact paths must be relative, not absolute.");
  if (relativePath.includes("\\")) throw new Error("Artifact paths must use POSIX separators.");
  const trimmed = relativePath.replace(/^\.\/+/, "");
  if (!trimmed.length) throw new Error("Artifact path must not be empty.");
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (!segment.length) throw new Error("Artifact path contains an empty segment.");
    if (segment === "." || segment === "..") throw new Error("Artifact path must not contain traversal segments.");
    if (!SEGMENT_PATTERN.test(segment)) throw new Error(`Artifact path segment is invalid: ${segment}`);
  }
  return segments.join("/");
}

function assertTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId)) throw new Error("Task id must be a safe identifier.");
}

export async function ensureTaskRoot(workspaceRoot: string, taskId: string): Promise<string> {
  assertTaskId(taskId);
  const root = path.resolve(workspaceRoot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const taskRoot = path.join(root, taskId);
  await mkdir(taskRoot, { recursive: true, mode: 0o700 });
  const [realRoot, realTaskRoot] = await Promise.all([realpath(root), realpath(taskRoot)]);
  if (realTaskRoot !== realRoot && !realTaskRoot.startsWith(realRoot + path.sep)) {
    throw new Error("Artifact root is outside the workspace.");
  }
  return realTaskRoot;
}

export async function resolveArtifactPath(workspaceRoot: string, taskId: string, relativePath: string): Promise<string> {
  const normalized = normalizeRelativePath(relativePath);
  const taskRoot = await ensureTaskRoot(workspaceRoot, taskId);
  const resolved = await resolveInsideRoot(taskRoot, normalized);
  if (resolved !== taskRoot && !resolved.startsWith(taskRoot + path.sep)) {
    throw new Error("Artifact path is outside the task workspace.");
  }
  return resolved;
}

export { normalizeRelativePath };
