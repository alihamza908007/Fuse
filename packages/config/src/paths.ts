import { realpath } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export function expandHome(value: string): string {
  if (value === "~") {
    return os.homedir();
  }
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

async function realpathNearestExisting(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    const parent = path.dirname(target);
    if (parent === target) {
      return target;
    }
    const parentResolved = await realpathNearestExisting(parent);
    const suffix = path.basename(target);
    return suffix.length > 0 ? path.join(parentResolved, suffix) : parentResolved;
  }
}

export async function resolveInsideRoot(root: string, relativePath: string): Promise<string> {
  const expanded = expandHome(relativePath);
  if (expanded.includes("\0")) {
    throw new Error(`Refusing to resolve a path containing a NUL byte: ${relativePath}`);
  }
  if (path.isAbsolute(expanded)) {
    throw new Error(`Refusing to resolve an absolute path inside a root: ${expanded}`);
  }
  const rootReal = await realpath(path.resolve(expandHome(root)));
  const candidate = path.resolve(rootReal, expanded);
  const resolved = await realpathNearestExisting(candidate);
  if (resolved !== rootReal && !resolved.startsWith(rootReal + path.sep)) {
    throw new Error(`Resolved path is outside the allowed root: ${resolved}`);
  }
  return resolved;
}
