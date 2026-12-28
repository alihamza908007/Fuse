import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface LaunchdConfig {
  repoRoot: string;
  nodePath: string;
  pnpmPath: string;
  logDir: string;
  label?: string;
  pathEnv?: string;
}

export interface LaunchdArgs {
  install: boolean;
  load: boolean;
  print: boolean;
}

const DEFAULT_LABEL = "com.fuse.worker";
const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_LABEL_LENGTH = 120;

function resolveLabel(config: LaunchdConfig): string {
  const label = config.label ?? DEFAULT_LABEL;
  if (label.length > MAX_LABEL_LENGTH || !LABEL_PATTERN.test(label)) {
    throw new Error("Launchd label is invalid.");
  }
  return label;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function defaultPathEnv(nodePath: string, pnpmPath: string): string {
  const entries = [
    path.dirname(nodePath),
    path.dirname(pnpmPath),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ];
  return [...new Set(entries.filter((entry) => entry.length > 0))].join(":");
}

/**
 * Renders a launchd property list that supervises the FUSE worker process.
 * The plist only starts the worker; it does not start Docker or the web app.
 */
export function renderWorkerPlist(config: LaunchdConfig): string {
  const label = resolveLabel(config);
  const command = `cd ${shellQuote(config.repoRoot)} && exec ${shellQuote(config.pnpmPath)} dev:worker`;
  const pathEnv = config.pathEnv ?? defaultPathEnv(config.nodePath, config.pnpmPath);
  const stdoutPath = path.join(config.logDir, "fuse-worker.out.log");
  const stderrPath = path.join(config.logDir, "fuse-worker.err.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>${escapeXml(command)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(config.repoRoot)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(pathEnv)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrPath)}</string>
</dict>
</plist>
`;
}

export function parseLaunchdArgs(argv: string[]): LaunchdArgs {
  let install = false;
  let load = false;
  let explicitPrint = false;
  for (const argument of argv) {
    if (argument === "--install") {
      install = true;
      continue;
    }
    if (argument === "--load") {
      load = true;
      continue;
    }
    if (argument === "--print") {
      explicitPrint = true;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  if (load && !install) throw new Error("--load requires --install.");
  return { install, load, print: explicitPrint || !install };
}

export interface LaunchdCliDeps {
  homeDir?: string;
  config?: LaunchdConfig;
  stdout?: (message: string) => void;
  mkdir?: (directory: string, options: { recursive: true }) => Promise<void>;
  writeFile?: (filePath: string, content: string) => Promise<void>;
  runLaunchctl?: (plistPath: string) => void;
}

export interface LaunchdCliResult {
  printed?: string;
  plistPath?: string;
  loaded: boolean;
}

function resolvePnpmPath(): string {
  try {
    const resolved = execFileSync("which", ["pnpm"], { encoding: "utf8" }).trim();
    if (resolved) return resolved;
  } catch {
    // Fall back to PATH resolution in the shell command.
  }
  return "pnpm";
}

export async function runLaunchdCli(argv: string[], deps: LaunchdCliDeps = {}): Promise<LaunchdCliResult> {
  const args = parseLaunchdArgs(argv);
  const homeDir = deps.homeDir ?? os.homedir();
  const config = deps.config ?? {
    repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    nodePath: process.execPath,
    pnpmPath: resolvePnpmPath(),
    logDir: path.join(homeDir, "Library", "Logs", "Fuse"),
    pathEnv: process.env.PATH
  };
  const stdout = deps.stdout ?? ((message: string) => console.log(message));
  const label = resolveLabel(config);
  const plistPath = path.join(homeDir, "Library", "LaunchAgents", `${label}.plist`);
  const result: LaunchdCliResult = { loaded: false };

  if (args.print) {
    const plist = renderWorkerPlist(config);
    result.printed = plist;
    stdout(plist);
  }

  if (args.install) {
    const ensureDirectory = deps.mkdir ?? ((directory: string, options: { recursive: true }) => mkdir(directory, options));
    const write = deps.writeFile ?? ((filePath: string, content: string) => writeFile(filePath, content, "utf8"));
    await ensureDirectory(config.logDir, { recursive: true });
    await ensureDirectory(path.dirname(plistPath), { recursive: true });
    await write(plistPath, renderWorkerPlist(config));
    result.plistPath = plistPath;
    stdout(`Installed ${plistPath}`);
  }

  if (args.load) {
    if (deps.runLaunchctl) {
      deps.runLaunchctl(plistPath);
    } else {
      execFileSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });
    }
    result.loaded = true;
    stdout(`Loaded ${label}. The worker will start at login and restart on exit.`);
  } else if (args.install) {
    stdout(`Next steps: launchctl load -w ${plistPath}`);
    stdout(`Stop and unload with: launchctl unload -w ${plistPath}`);
  }

  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runLaunchdCli(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`✗ ${error instanceof Error ? error.message : "launchd setup failed."}`);
    process.exit(1);
  });
}
