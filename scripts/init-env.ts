import { randomBytes } from "node:crypto";
import { access, chmod, constants, readFile, writeFile } from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export interface RenderEnvInput {
  password: string;
  port: number;
  memoryDir: string;
  workspaceDir: string;
}

const MAX_PORT = 65535;

export async function selectPort({
  start,
  isFree
}: {
  start: number;
  isFree: (candidate: number) => Promise<boolean>;
}): Promise<number> {
  for (let candidate = start; candidate <= MAX_PORT; candidate += 1) {
    if (await isFree(candidate)) {
      return candidate;
    }
  }
  throw new Error(`No free port found between ${start} and ${MAX_PORT}`);
}

export function renderEnv(input: RenderEnvInput): string {
  const databaseUrl = `postgresql://fuse:${input.password}@127.0.0.1:${input.port}/fuse`;
  const lines = [
    "POSTGRES_DB=fuse",
    "POSTGRES_USER=fuse",
    `FUSE_DB_PASSWORD=${input.password}`,
    `FUSE_DB_PORT=${input.port}`,
    `DATABASE_URL=${databaseUrl}`,
    `FUSE_MEMORY_DIR=${input.memoryDir}`,
    `FUSE_WORKSPACE_DIR=${input.workspaceDir}`,
    "OLLAMA_BASE_URL=http://127.0.0.1:11434",
    "FUSE_WEB_PORT=3210",
    "FUSE_WORKER_CONCURRENCY=2",
    "FUSE_ARTIFACT_RETENTION_DAYS=30",
    "FUSE_APPROVAL_TTL_HOURS=24",
    "LOG_LEVEL=info"
  ];
  return `${lines.join("\n")}\n`;
}

const PORT_PROBE_TIMEOUT_MS = 1000;

async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (free: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(free);
    };
    socket.once("connect", () => {
      finish(false);
    });
    socket.once("error", (error: Error) => {
      finish((error as NodeJS.ErrnoException).code === "ECONNREFUSED");
    });
    socket.once("timeout", () => {
      finish(false);
    });
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS);
  });
}

async function readEnvExample(): Promise<Record<string, string>> {
  const content = await readFile(".env.example", "utf8");
  const result: Record<string, string> = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const force = args.includes("--force");

  const example = await readEnvExample();
  const startPort = Number(example.FUSE_DB_PORT ?? 55432);

  if ((await fileExists(".env")) && !force) {
    console.log("Keeping existing .env");
    process.exit(0);
  }

  const password = randomBytes(32).toString("base64url");
  const port = await selectPort({ start: startPort, isFree: isPortFree });
  const content = renderEnv({
    password,
    port,
    memoryDir: path.join(os.homedir(), "Desktop", "Fuse-Memory"),
    workspaceDir: path.join(os.homedir(), "Desktop", "Fuse-Workspace")
  });

  await writeFile(".env", content, { encoding: "utf8", mode: 0o600 });
  await chmod(".env", 0o600);

  console.log(`Wrote .env with FUSE_DB_PORT=${port}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
