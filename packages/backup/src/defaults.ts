import * as path from "node:path";
import { loadEnv } from "@fuse/config";
import { db } from "@fuse/database";
import {
  BackupError,
  type BackupCommandRunner,
  type BackupManifest,
  type BackupSummary,
  type RestoreDatabaseResult,
  type RestoreFilesResult
} from "./types";
import {
  createBackup,
  defaultCommandRunner,
  inspectBackup,
  isSafeBackupId,
  listBackups,
  parsePostgresConnection,
  restoreDatabase,
  restoreFiles,
  verifyBackup
} from "./service";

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

async function dumpSystemDatabase(destinationFile: string): Promise<void> {
  const env = loadEnv();
  const connection = parsePostgresConnection(env.DATABASE_URL);
  await defaultCommandRunner(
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
  return restoreDatabase(resolveSystemBackupDir(backupId, env.FUSE_MEMORY_DIR), {
    env,
    knownMigrations,
    envFilePath: options.envFilePath,
    switchConnection: options.switchConnection,
    runCommand: options.runCommand
  });
}
