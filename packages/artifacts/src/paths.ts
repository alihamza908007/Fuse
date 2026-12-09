import { chmod, mkdir, realpath } from "node:fs/promises";
import * as path from "node:path";
import { resolveInsideRoot } from "@fuse/config";

const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const PATH_SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

function validateTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new Error("Invalid task id for artifact workspace.");
  }
}

function validateRelativePath(relativePath: string): void {
  if (relativePath.includes("\0")) {
    throw new Error("Artifact path contains a NUL byte.");
  }
  if (relativePath.length === 0 || relativePath.startsWith("/") || /^[A-Za-z]:/.test(relativePath)) {
    throw new Error("Artifact path must be a non-empty relative path; absolute paths are not allowed.");
  }
  if (relativePath.includes("\\")) {
    throw new Error("Artifact path contains an invalid backslash.");
  }
  const segments = relativePath.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === ".." || !PATH_SEGMENT_PATTERN.test(segment))) {
    throw new Error("Artifact path contains an invalid path segment.");
  }
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function ensureTaskRoot(workspaceRoot: string, taskId: string): Promise<string> {
  validateTaskId(taskId);
  const workspacePath = path.resolve(workspaceRoot);
  await mkdir(workspacePath, { recursive: true, mode: 0o700 });
  const workspaceReal = await realpath(workspacePath);
  const taskPath = path.join(workspaceReal, taskId);
  await mkdir(taskPath, { recursive: true, mode: 0o700 });
  const taskReal = await realpath(taskPath);
  if (!isInside(workspaceReal, taskReal) || taskReal === workspaceReal) {
    throw new Error("Task artifact directory resolves outside the workspace.");
  }
  await chmod(taskReal, 0o700);
  return taskReal;
}

export async function resolveArtifactPath(workspaceRoot: string, taskId: string, relativePath: string): Promise<string> {
  validateRelativePath(relativePath);
  const taskRoot = await ensureTaskRoot(workspaceRoot, taskId);
  const resolved = await resolveInsideRoot(taskRoot, relativePath);
  if (!isInside(taskRoot, resolved)) {
    throw new Error("Artifact path resolves outside the task workspace.");
  }
  return resolved;
}
