import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createLogger } from "@fuse/observability";

const logger = createLogger("mac-adapter");
const execFileAsync = promisify(execFile);

/**
 * macOS notification adapter, opt-in and disabled until enabled in Settings.
 * Uses child_process.execFile with argument arrays (never a shell string).
 */
export function isMacOsAdapterEnabled(): boolean {
  return process.env.FUSE_MACOS_NOTIFICATIONS === "1";
}

/** Escapes a value for an AppleScript string literal. */
function appleScriptString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export async function notifyToMac({ title, message }: { title: string; message: string }): Promise<void> {
  if (!isMacOsAdapterEnabled()) {
    logger.info("macOS adapter disabled; skipping native notification", { title });
    return;
  }
  const script = `display notification ${appleScriptString(message)} with title ${appleScriptString(title)}`;
  await execFileAsync("osascript", ["-e", script]);
}
