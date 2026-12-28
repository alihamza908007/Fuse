import { z } from "zod";
import type { AppEnv } from "@fuse/config";

export const BACKUP_SCHEMA_VERSION = 1 as const;
export const BACKUP_MANIFEST_FILE = "manifest.json";
export const BACKUP_DATABASE_FILE = "database.sql";

export type BackupScope = "memory" | "workspace" | "database";

export const BackupFileEntrySchema = z
  .object({
    scope: z.enum(["memory", "workspace", "database"]),
    path: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().min(0)
  })
  .strict();

export type BackupFileEntry = z.infer<typeof BackupFileEntrySchema>;

export const BackupManifestSchema = z
  .object({
    schemaVersion: z.literal(BACKUP_SCHEMA_VERSION),
    id: z.string().min(1),
    createdAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "Invalid ISO timestamp"),
    includeWorkspace: z.boolean(),
    database: z
      .object({
        dumpFile: z.literal(BACKUP_DATABASE_FILE),
        latestMigration: z.string().min(1).nullable(),
        migrationCount: z.number().int().min(0)
      })
      .strict(),
    files: z.array(BackupFileEntrySchema)
  })
  .strict();

export type BackupManifest = z.infer<typeof BackupManifestSchema>;

export interface BackupSummary {
  id: string;
  createdAt: string;
  includeWorkspace: boolean;
  fileCount: number;
  totalBytes: number;
  latestMigration: string | null;
  migrationCount: number;
  backupDir: string;
}

export type BackupErrorCode =
  | "BACKUP_NOT_FOUND"
  | "BACKUP_INVALID"
  | "BACKUP_INCOMPATIBLE"
  | "BACKUP_HASH_MISMATCH"
  | "BACKUP_PATH_UNSAFE"
  | "RESTORE_TARGET_EXISTS"
  | "RESTORE_FAILED"
  | "DATABASE_DUMP_FAILED"
  | "ENV_UPDATE_FAILED";

export class BackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export type BackupCommandEnv = Record<string, string | undefined>;

export type BackupCommandRunner = (
  command: string,
  args: string[],
  options?: { env?: BackupCommandEnv; cwd?: string; stdinFile?: string; stdoutFile?: string }
) => Promise<{ stdout: string; stderr: string }>;

export interface CreateBackupOptions {
  memoryRoot: string;
  workspaceRoot: string;
  includeWorkspace: boolean;
  destinationRoot?: string;
  approvedRoots?: string[];
  now?: Date;
  backupId?: string;
  dumpDatabase: (destinationFile: string) => Promise<void>;
  getMigrationInfo: () => Promise<{ latestMigration: string | null; migrationCount: number }>;
}

export interface VerifyBackupOptions {
  knownMigrations?: string[];
}

export interface RestoreFilesOptions {
  memoryRoot: string;
  workspaceRoot: string;
  restoreWorkspace: boolean;
}

export interface RestoreFilesResult {
  memoryPreRestorePath: string | null;
  workspacePreRestorePath: string | null;
}

export interface RestoreDatabaseOptions {
  env: AppEnv;
  knownMigrations?: string[];
  envFilePath?: string;
  switchConnection?: boolean;
  runCommand?: BackupCommandRunner;
}

export interface RestoreDatabaseResult {
  databaseName: "fuse_restore";
  switched: boolean;
  restartRequired: boolean;
}

export interface RollbackRestoredFilesOptions {
  memoryRoot: string;
  workspaceRoot: string;
  restoreWorkspace: boolean;
}
