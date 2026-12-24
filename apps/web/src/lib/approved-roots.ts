import { realpath, stat } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expandHome } from "@fuse/config";

export type ApprovedRootErrorCode = "INVALID_ROOT_PATH";

export class ApprovedRootError extends Error {
  readonly code: ApprovedRootErrorCode;

  constructor(message: string) {
    super(message);
    this.name = "ApprovedRootError";
    this.code = "INVALID_ROOT_PATH";
  }
}

/**
 * Validates and canonicalizes a user-provided approved-root path.
 * Rejects empty/relative/NUL paths, missing paths, regular files,
 * filesystem root and the user's home directory.
 */
export async function resolveApprovedRootPath(raw: string): Promise<string> {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    throw new ApprovedRootError("Provide an absolute directory path.");
  }
  const expanded = expandHome(trimmed);
  if (!path.isAbsolute(expanded)) {
    throw new ApprovedRootError("Provide an absolute directory path.");
  }

  let resolved: string;
  try {
    resolved = await realpath(expanded);
  } catch {
    throw new ApprovedRootError("The directory does not exist.");
  }

  let info;
  try {
    info = await stat(resolved);
  } catch {
    throw new ApprovedRootError("The directory does not exist.");
  }
  if (!info.isDirectory()) {
    throw new ApprovedRootError("The path must be a directory.");
  }

  const normalized = path.resolve(resolved);
  let home = path.resolve(os.homedir());
  try {
    home = await realpath(home);
  } catch {
    // keep lexical home when realpath is unavailable
  }
  const filesystemRoot = path.parse(normalized).root;
  if (normalized === filesystemRoot || normalized === home) {
    throw new ApprovedRootError("Choose a specific directory rather than the filesystem root or home directory.");
  }

  return resolved;
}
