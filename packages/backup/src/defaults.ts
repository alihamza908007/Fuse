import * as fs from "node:fs/promises";
import * as path from "node:path";
import { loadEnv, type AppEnv } from "@fuse/config";
import { db } from "@fuse/database";
import {
  BackupError,
  type BackupCommandRunner,
  type BackupManifest,
  type BackupSummary,
  type RestoreDatabaseResult,
  type RestoreFilesResult,
  type RollbackRestoredFilesOptions
} from "./types";
import {
  assertRestoreTargetAvailable,
  createBackup,
  defaultCommandRunner,
  findRepoRoot,
  inspectBackup,
  isSafeBackupId,
  listBackups,
  parsePostgresConnection,
  restoreDatabase,
  restoreFiles,
  rollbackRestoredFiles,
  verifyBackup
} from "./service";

const POSTGRES_TOOL_COMMANDS = new Set(["pg_dump", "psql", "createdb"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const COMPOSE_SERVICE = "fuse-db";

export async function getKnownMigrationNames(): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ migration_name: string }>>`
    SELECT migration_name FROM "_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name ASC
  `;
  return rows.map((row) => row.migration_name);
}

export async function getSystemMigrationInfo(): Promise<{ latestMigration: string | null; migrationCount: number }> {
  const names = await getKnownMigrationNames();
  return {
    latestMigration: names.length > 0 ? (names[names.length - 1] ?? null) : null,
    migrationCount: names.length
  };
}

export function parseToolMajor(versionOutput: string): number | null {
  const match = /\b(\d+)\.\d+/.exec(versionOutput);
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isInteger(major) && major > 0 ? major : null;
}

function parseServerMajor(versionOutput: string): number | null {
  const value = Number(versionOutput.trim().split(/\s+/)[0]);
  if (!Number.isInteger(value) || value < 1) return null;
  return value >= 10000 ? Math.floor(value / 10000) : value;
}

/** Rewrites client args for execution inside the local compose database container. */
export function rewritePostgresArgsForContainer(args: string[]): string[] {
  const rewritten: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-h" || arg === "--host" || arg === "-p" || arg === "--port") {
      index += 1;
      continue;
    }
    rewritten.push(arg);
  }
  return rewritten;
}

/**
 * Container tools cannot write to host paths. Pull pg_dump's output file
 * argument out of argv so the host runner can stream stdout into that file.
 */
export function extractPgDumpOutputFile(args: string[]): { args: string[]; stdoutFile?: string } {
  const rewritten: string[] = [];
  let stdoutFile: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--file" || arg === "-f") {
      const next = args[index + 1];
      if (next !== undefined && stdoutFile === undefined) {
        stdoutFile = next;
        index += 1;
        continue;
      }
    }
    if (arg.startsWith("--file=")) {
      if (stdoutFile === undefined && arg.length > "--file=".length) {
        stdoutFile = arg.slice("--file=".length);
        continue;
      }
    }
    if (arg.startsWith("-f") && arg.length > 2 && stdoutFile === undefined) {
      stdoutFile = arg.slice(2);
      continue;
    }
    rewritten.push(arg);
  }
  return stdoutFile === undefined ? { args: rewritten } : { args: rewritten, stdoutFile };
}

export interface SystemCommandRunnerOptions {
  env: AppEnv;
  repoRoot?: string;
  envFilePath?: string;
  composeFilePath?: string;
  runCommand?: BackupCommandRunner;
}

type PostgresToolMode = "host" | "docker";

async function probeToolMajor(runCommand: BackupCommandRunner, command: string): Promise<number | null> {
  try {
    const result = await runCommand(command, ["--version"]);
    return parseToolMajor(result.stdout || result.stderr);
  } catch {
    return null;
  }
}

async function probeHostServerMajor(
  runCommand: BackupCommandRunner,
  env: AppEnv,
  connection: ReturnType<typeof parsePostgresConnection>
): Promise<number | null> {
  try {
    const result = await runCommand(
      "psql",
      [
        "-h",
        connection.host,
        "-p",
        connection.port,
        "-U",
        connection.user,
        "-d",
        "postgres",
        "-tAc",
        "SHOW server_version_num"
      ],
      { env: { PGPASSWORD: connection.password } }
    );
    return parseServerMajor(result.stdout);
  } catch {
    return null;
  }
}

/**
 * Uses matching host PostgreSQL client tools when available, otherwise falls
 * back to the tools bundled inside the local FUSE Compose database container.
 * This keeps Docker Compose as the only documented database prerequisite.
 */
export async function createSystemCommandRunner(options: SystemCommandRunnerOptions): Promise<BackupCommandRunner> {
  const baseRunner = options.runCommand ?? defaultCommandRunner;
  const repoRoot = options.repoRoot ?? (await findRepoRoot());
  const envFilePath = options.envFilePath ?? path.join(repoRoot, ".env");
  const composeFilePath = options.composeFilePath ?? path.join(repoRoot, "infra", "compose.yaml");
  const connection = parsePostgresConnection(options.env.DATABASE_URL);
  const pgEnv = { PGPASSWORD: connection.password };
  let modePromise: Promise<PostgresToolMode> | null = null;

  async function composeBase(includeEnvFile: boolean): Promise<string[]> {
    const prefix = ["compose"];
    if (includeEnvFile) prefix.push("--env-file", envFilePath);
    prefix.push("-f", composeFilePath);
    return prefix;
  }

  async function composeExecPrefix(includeEnvFile: boolean): Promise<string[]> {
    const prefix = await composeBase(includeEnvFile);
    prefix.push("exec", "-T", "-e", "PGPASSWORD", COMPOSE_SERVICE);
    return prefix;
  }

  async function resolveMode(): Promise<PostgresToolMode> {
    const [pgDumpMajor, psqlMajor, createdbMajor] = await Promise.all([
      probeToolMajor(baseRunner, "pg_dump"),
      probeToolMajor(baseRunner, "psql"),
      probeToolMajor(baseRunner, "createdb")
    ]);
    if (pgDumpMajor !== null && psqlMajor !== null && createdbMajor !== null) {
      const serverMajor = await probeHostServerMajor(baseRunner, options.env, connection);
      if (serverMajor !== null && [pgDumpMajor, psqlMajor, createdbMajor].every((major) => major === serverMajor)) {
        return "host";
      }
    }

    if (
      !LOOPBACK_HOSTS.has(connection.host) ||
      connection.port !== String(options.env.FUSE_DB_PORT)
    ) {
      throw new Error("No compatible PostgreSQL client tools are available.");
    }
    try {
      await fs.access(composeFilePath);
    } catch {
      throw new Error("No compatible PostgreSQL client tools are available.");
    }
    const hasEnvFile = await fs
      .access(envFilePath)
      .then(() => true)
      .catch(() => false);
    const basePrefix = await composeBase(hasEnvFile);
    const execPrefix = await composeExecPrefix(hasEnvFile);
    const runnerOptions = { cwd: repoRoot, env: pgEnv };
    try {
      const container = await baseRunner("docker", [...basePrefix, "ps", "-q", COMPOSE_SERVICE], {
        cwd: repoRoot
      });
      if (container.stdout.trim().length === 0) {
        throw new Error("Database container is not running.");
      }
      const serverResult = await baseRunner(
        "docker",
        [...execPrefix, "psql", "-U", connection.user, "-d", "postgres", "-tAc", "SHOW server_version_num"],
        runnerOptions
      );
      const serverMajor = parseServerMajor(serverResult.stdout);
      const dumpResult = await baseRunner("docker", [...execPrefix, "pg_dump", "--version"], runnerOptions);
      const containerDumpMajor = parseToolMajor(dumpResult.stdout || dumpResult.stderr);
      if (serverMajor === null || containerDumpMajor === null || serverMajor !== containerDumpMajor) {
        throw new Error("Container PostgreSQL tools do not match the server.");
      }
      return "docker";
    } catch {
      throw new Error("No compatible PostgreSQL client tools are available.");
    }
  }

  return async (command, args, commandOptions = {}) => {
    if (!POSTGRES_TOOL_COMMANDS.has(command)) {
      return baseRunner(command, args, commandOptions);
    }
    if (modePromise === null) modePromise = resolveMode();
    const mode = await modePromise;
    if (mode === "host") {
      return baseRunner(command, args, commandOptions);
    }
    const hasEnvFile = await fs
      .access(envFilePath)
      .then(() => true)
      .catch(() => false);
    const prefix = await composeExecPrefix(hasEnvFile);
    let containerArgs = rewritePostgresArgsForContainer(args);
    let stdoutFile = commandOptions.stdoutFile;
    if (command === "pg_dump") {
      const extracted = extractPgDumpOutputFile(containerArgs);
      containerArgs = extracted.args;
      if (extracted.stdoutFile !== undefined) {
        if (stdoutFile !== undefined && stdoutFile !== extracted.stdoutFile) {
          throw new Error("PostgreSQL command has conflicting output files.");
        }
        stdoutFile = extracted.stdoutFile;
      }
    }
    return baseRunner("docker", [...prefix, command, ...containerArgs], {
      ...commandOptions,
      ...(stdoutFile === undefined ? {} : { stdoutFile }),
      cwd: repoRoot
    });
  };
}

async function dumpSystemDatabase(destinationFile: string): Promise<void> {
  const env = loadEnv();
  const connection = parsePostgresConnection(env.DATABASE_URL);
  const runCommand = await createSystemCommandRunner({ env });
  await runCommand(
    "pg_dump",
    [
      "-h",
      connection.host,
      "-p",
      connection.port,
      "-U",
      connection.user,
      "-d",
      connection.database,
      "--no-owner",
      "--no-privileges",
      "--format=plain",
      "--file",
      destinationFile
    ],
    { env: { PGPASSWORD: connection.password } }
  );
}

export async function createSystemBackup(options: { includeWorkspace?: boolean } = {}): Promise<BackupSummary> {
  const env = loadEnv();
  return createBackup({
    memoryRoot: env.FUSE_MEMORY_DIR,
    workspaceRoot: env.FUSE_WORKSPACE_DIR,
    includeWorkspace: options.includeWorkspace ?? false,
    dumpDatabase: dumpSystemDatabase,
    getMigrationInfo: getSystemMigrationInfo
  });
}

export async function listSystemBackups(): Promise<BackupSummary[]> {
  return listBackups(loadEnv().FUSE_MEMORY_DIR);
}

export function resolveSystemBackupDir(backupId: string, memoryRoot = loadEnv().FUSE_MEMORY_DIR): string {
  if (!isSafeBackupId(backupId)) {
    throw new BackupError("BACKUP_INVALID", "Backup id is invalid.");
  }
  return path.join(memoryRoot, "backups", "system", backupId);
}

export async function inspectSystemBackup(backupId: string): Promise<BackupSummary> {
  return inspectBackup(resolveSystemBackupDir(backupId));
}

export async function verifySystemBackup(backupId: string, options: { knownMigrations?: string[] } = {}): Promise<BackupManifest> {
  const knownMigrations = options.knownMigrations ?? (await getKnownMigrationNames());
  return verifyBackup(resolveSystemBackupDir(backupId), { knownMigrations });
}

export async function restoreSystemFiles(
  backupId: string,
  options: { restoreWorkspace?: boolean; memoryRoot?: string; workspaceRoot?: string } = {}
): Promise<RestoreFilesResult> {
  const env = loadEnv();
  const memoryRoot = options.memoryRoot ?? env.FUSE_MEMORY_DIR;
  const workspaceRoot = options.workspaceRoot ?? env.FUSE_WORKSPACE_DIR;
  return restoreFiles(resolveSystemBackupDir(backupId, memoryRoot), {
    memoryRoot,
    workspaceRoot,
    restoreWorkspace: options.restoreWorkspace ?? false
  });
}

export async function rollbackSystemFiles(
  result: RestoreFilesResult,
  options: { restoreWorkspace: boolean } & Partial<Pick<RollbackRestoredFilesOptions, "memoryRoot" | "workspaceRoot">> = {
    restoreWorkspace: false
  }
): Promise<void> {
  const env = loadEnv();
  return rollbackRestoredFiles(result, {
    memoryRoot: options.memoryRoot ?? env.FUSE_MEMORY_DIR,
    workspaceRoot: options.workspaceRoot ?? env.FUSE_WORKSPACE_DIR,
    restoreWorkspace: options.restoreWorkspace
  });
}

export async function assertSystemRestoreTargetAvailable(options: { runCommand?: BackupCommandRunner } = {}): Promise<void> {
  const env = loadEnv();
  const runCommand = options.runCommand ?? (await createSystemCommandRunner({ env }));
  await assertRestoreTargetAvailable({ env, runCommand });
}

export async function restoreSystemDatabase(
  backupId: string,
  options: {
    knownMigrations?: string[];
    envFilePath?: string;
    switchConnection?: boolean;
    runCommand?: BackupCommandRunner;
  } = {}
): Promise<RestoreDatabaseResult> {
  const env = loadEnv();
  const knownMigrations = options.knownMigrations ?? (await getKnownMigrationNames());
  const runCommand = options.runCommand ?? (await createSystemCommandRunner({ env }));
  return restoreDatabase(resolveSystemBackupDir(backupId, env.FUSE_MEMORY_DIR), {
    env,
    knownMigrations,
    envFilePath: options.envFilePath,
    switchConnection: options.switchConnection,
    runCommand
  });
}
