import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants, createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import {
  BACKUP_DATABASE_FILE,
  BACKUP_MANIFEST_FILE,
  BACKUP_SCHEMA_VERSION,
  BackupError,
  BackupManifestSchema,
  type BackupCommandRunner,
  type BackupFileEntry,
  type BackupManifest,
  type BackupScope,
  type BackupSummary,
  type CreateBackupOptions,
  type RestoreDatabaseOptions,
  type RestoreDatabaseResult,
  type RestoreFilesOptions,
  type RestoreFilesResult,
  type RollbackRestoredFilesOptions,
  type VerifyBackupOptions
} from "./types";

export const RESTORE_DATABASE_NAME = "fuse_restore" as const;

const execFileAsync = promisify(execFile);
const BACKUP_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
const MAX_BACKUP_ID_LENGTH = 120;

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

const MAX_COMMAND_OUTPUT = 50 * 1024 * 1024;

/** Default command runner. Credentials and secrets belong in options.env, never argv. */
export const defaultCommandRunner: BackupCommandRunner = async (command, args, options = {}) => {
  try {
    if (options.stdinFile || options.stdoutFile) {
      return await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          stdio: [options.stdinFile ? "pipe" : "ignore", "pipe", "pipe"]
        });
        let settled = false;
        let input: ReturnType<typeof createReadStream> | null = null;
        let output: ReturnType<typeof createWriteStream> | null = null;
        let stdout = "";
        let stderr = "";
        const fail = () => {
          if (settled) return;
          settled = true;
          input?.destroy();
          output?.destroy();
          child.kill();
          reject(new Error(`Command failed: ${command}`));
        };
        child.stdout!.on("data", (chunk: Buffer) => {
          if (!options.stdoutFile && stdout.length < MAX_COMMAND_OUTPUT) stdout += chunk.toString();
        });
        child.stderr!.on("data", (chunk: Buffer) => {
          if (stderr.length < MAX_COMMAND_OUTPUT) stderr += chunk.toString();
        });
        if (options.stdoutFile) {
          output = createWriteStream(options.stdoutFile, { flags: "wx" });
          output.on("error", fail);
          child.stdout!.pipe(output);
        }
        if (options.stdinFile) {
          input = createReadStream(options.stdinFile);
          child.stdin?.on("error", () => {
            // The close/error handlers report the failed command.
          });
          input.on("error", fail);
          input.pipe(child.stdin!);
        }
        child.on("error", fail);
        child.on("close", (code) => {
          if (settled) return;
          if (code !== 0) {
            fail();
            return;
          }
          const done = () => {
            if (settled) return;
            settled = true;
            resolve({ stdout, stderr });
          };
          if (output && !output.writableFinished) {
            output.once("finish", done);
            output.once("error", fail);
          } else {
            done();
          }
        });
      });
    }
    const result = await execFileAsync(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      maxBuffer: MAX_COMMAND_OUTPUT
    });
    return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  } catch {
    throw new Error(`Command failed: ${command}`);
  }
};

export function isSafeBackupId(id: string): boolean {
  return id.length > 0 && id.length <= MAX_BACKUP_ID_LENGTH && id !== "." && id !== ".." && BACKUP_ID_PATTERN.test(id);
}

function isSafeRelativePath(relativePath: string): boolean {
  if (relativePath.length === 0 || relativePath.includes("\0") || relativePath.includes("\\")) return false;
  if (relativePath.startsWith("/")) return false;
  const segments = relativePath.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function canonicalizeNearestExisting(target: string): Promise<string> {
  const absolute = path.resolve(target);
  try {
    return await fs.realpath(absolute);
  } catch {
    const parent = path.dirname(absolute);
    if (parent === absolute) return absolute;
    const parentReal = await canonicalizeNearestExisting(parent);
    const base = path.basename(absolute);
    return base.length > 0 ? path.join(parentReal, base) : parentReal;
  }
}

function isStrictlyInside(parent: string, child: string): boolean {
  return child.startsWith(parent + path.sep);
}

function isSameOrInside(parent: string, child: string): boolean {
  return child === parent || isStrictlyInside(parent, child);
}

async function sha256File(filePath: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      hash.update(buffer);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve());
  });
  return { sha256: hash.digest("hex"), size };
}

function backupFilePath(backupDir: string, scope: BackupScope, relativePath: string): string {
  if (scope === "database") {
    return path.join(backupDir, relativePath);
  }
  return path.join(backupDir, scope, ...relativePath.split("/"));
}

/**
 * Resolves a manifest file path after checking every component beneath the
 * backup scope root, rejecting symlinked directories as well as symlinked files.
 */
async function resolveSafeBackupFile(
  resolvedDir: string,
  scope: BackupScope,
  relativePath: string
): Promise<string> {
  const allowedRoot = scope === "database" ? resolvedDir : path.join(resolvedDir, scope);
  if (scope !== "database") {
    let rootInfo;
    try {
      rootInfo = await fs.lstat(allowedRoot);
    } catch {
      throw new BackupError("BACKUP_INVALID", "A file listed in the backup manifest is missing.");
    }
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup scope directories must be regular directories.");
    }
  }

  const segments = relativePath.split("/");
  let current = allowedRoot;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]!);
    let info;
    try {
      info = await fs.lstat(current);
    } catch {
      throw new BackupError("BACKUP_INVALID", "A file listed in the backup manifest is missing.");
    }
    if (info.isSymbolicLink()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup paths must not traverse symbolic links.");
    }
    if (index < segments.length - 1) {
      if (!info.isDirectory()) {
        throw new BackupError("BACKUP_INVALID", "A backup file parent is not a directory.");
      }
      continue;
    }
    if (!info.isFile()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup files must be regular files.");
    }
  }

  let real: string;
  try {
    real = await fs.realpath(current);
  } catch {
    throw new BackupError("BACKUP_INVALID", "A file listed in the backup manifest is missing.");
  }
  if (!isStrictlyInside(allowedRoot, path.resolve(backupFilePath(resolvedDir, scope, relativePath))) || real !== path.resolve(current)) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Backup file resolves outside its backup directory.");
  }
  return real;
}

async function copyFileVerified(sourcePath: string, destinationPath: string, entry: BackupFileEntry): Promise<void> {
  const hash = createHash("sha256");
  let size = 0;
  const sourceHandle = await fs.open(sourcePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const source = sourceHandle.createReadStream();
    const destination = createWriteStream(destinationPath, { flags: "wx" });
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      }
    });
    await pipeline(source, meter, destination);
  } finally {
    await sourceHandle.close().catch(() => {});
  }
  if (size !== entry.size || hash.digest("hex") !== entry.sha256) {
    throw new BackupError("BACKUP_HASH_MISMATCH", "A backup file does not match its manifest hash.");
  }
}

function summaryFromManifest(manifest: BackupManifest, backupDir: string): BackupSummary {
  return {
    id: manifest.id,
    createdAt: manifest.createdAt,
    includeWorkspace: manifest.includeWorkspace,
    fileCount: manifest.files.length,
    totalBytes: manifest.files.reduce((total, file) => total + file.size, 0),
    latestMigration: manifest.database.latestMigration,
    migrationCount: manifest.database.migrationCount,
    backupDir
  };
}

async function readManifest(backupDir: string): Promise<{ manifest: BackupManifest; resolvedDir: string }> {
  let resolvedDir: string;
  try {
    resolvedDir = await fs.realpath(backupDir);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      throw new BackupError("BACKUP_NOT_FOUND", "Backup was not found.");
    }
    throw new BackupError("BACKUP_INVALID", "Backup directory is unavailable.");
  }

  let raw: string;
  try {
    raw = await fs.readFile(path.join(resolvedDir, BACKUP_MANIFEST_FILE), "utf8");
  } catch {
    throw new BackupError("BACKUP_INVALID", "Backup manifest is missing or unreadable.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new BackupError("BACKUP_INVALID", "Backup manifest is not valid JSON.");
  }

  const parsed = BackupManifestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new BackupError("BACKUP_INVALID", "Backup manifest is invalid.");
  }
  const manifest = parsed.data;

  if (!isSafeBackupId(manifest.id) || manifest.id !== path.basename(resolvedDir)) {
    throw new BackupError("BACKUP_INVALID", "Backup manifest id does not match its backup directory.");
  }

  const seen = new Set<string>();
  for (const entry of manifest.files) {
    if (!isSafeRelativePath(entry.path)) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup manifest contains an unsafe file path.");
    }
    if (entry.scope === "memory" && (entry.path === "backups/system" || entry.path.startsWith("backups/system/"))) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup manifest cannot contain system backup files.");
    }
    const key = `${entry.scope}:${entry.path}`;
    if (seen.has(key)) {
      throw new BackupError("BACKUP_INVALID", "Backup manifest contains duplicate file entries.");
    }
    seen.add(key);
  }

  if (!manifest.includeWorkspace && manifest.files.some((entry) => entry.scope === "workspace")) {
    throw new BackupError("BACKUP_INVALID", "Backup manifest includes workspace files but excludes workspace.");
  }
  const databaseEntries = manifest.files.filter((entry) => entry.scope === "database");
  if (
    databaseEntries.length !== 1 ||
    databaseEntries[0]?.path !== BACKUP_DATABASE_FILE ||
    manifest.database.dumpFile !== BACKUP_DATABASE_FILE
  ) {
    throw new BackupError("BACKUP_INVALID", "Backup manifest must describe exactly one database dump.");
  }

  return { manifest, resolvedDir };
}

async function verifyManifestFiles(manifest: BackupManifest, resolvedDir: string): Promise<void> {
  for (const entry of manifest.files) {
    const physical = backupFilePath(resolvedDir, entry.scope, entry.path);
    const resolvedPhysical = path.resolve(physical);
    const allowedRoot = entry.scope === "database" ? resolvedDir : path.join(resolvedDir, entry.scope);
    if (!isStrictlyInside(allowedRoot, resolvedPhysical)) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Backup file resolves outside its backup directory.");
    }
    const safePath = await resolveSafeBackupFile(resolvedDir, entry.scope, entry.path);
    const hashed = await sha256File(safePath);
    if (hashed.size !== entry.size || hashed.sha256 !== entry.sha256) {
      throw new BackupError("BACKUP_HASH_MISMATCH", "A backup file does not match its manifest hash.");
    }
  }
}

function assertMigrationCompatible(manifest: BackupManifest, knownMigrations: string[] | undefined): void {
  if (knownMigrations === undefined) return;
  const latest = manifest.database.latestMigration;
  if (latest !== null && !knownMigrations.includes(latest)) {
    throw new BackupError("BACKUP_INCOMPATIBLE", "Backup migration is not compatible with this database.");
  }
}

async function copyTreeWithManifest(
  sourceRoot: string,
  destinationRoot: string,
  scope: BackupScope,
  entries: BackupFileEntry[],
  skipPaths: Set<string>
): Promise<void> {
  async function walk(sourceDir: string, relativePrefix: string): Promise<void> {
    const names = (await fs.readdir(sourceDir)).sort();
    for (const name of names) {
      const sourcePath = path.join(sourceDir, name);
      if (skipPaths.has(sourcePath)) continue;
      const relativePath = relativePrefix.length > 0 ? `${relativePrefix}/${name}` : name;
      const info = await fs.lstat(sourcePath);
      if (info.isSymbolicLink()) {
        throw new BackupError("BACKUP_PATH_UNSAFE", "Backup sources must not contain symbolic links.");
      }
      if (info.isDirectory()) {
        await walk(sourcePath, relativePath);
        continue;
      }
      if (!info.isFile()) {
        throw new BackupError("BACKUP_PATH_UNSAFE", "Backup sources must contain only regular files and directories.");
      }
      if (!isSafeRelativePath(relativePath)) {
        throw new BackupError("BACKUP_PATH_UNSAFE", "Backup source path is unsafe.");
      }
      const destinationPath = path.join(destinationRoot, ...relativePath.split("/"));
      await fs.mkdir(path.dirname(destinationPath), { recursive: true });
      await fs.copyFile(sourcePath, destinationPath);
      const hashed = await sha256File(destinationPath);
      entries.push({ scope, path: relativePath, sha256: hashed.sha256, size: hashed.size });
    }
  }

  await walk(sourceRoot, "");
}

async function resolveDirectoryRoot(root: string, label: string): Promise<string> {
  let resolved: string;
  try {
    resolved = await fs.realpath(path.resolve(root));
  } catch {
    throw new BackupError("BACKUP_INVALID", `${label} directory is unavailable.`);
  }
  const info = await fs.stat(resolved);
  if (!info.isDirectory()) {
    throw new BackupError("BACKUP_INVALID", `${label} path is not a directory.`);
  }
  return resolved;
}

export async function createBackup(options: CreateBackupOptions): Promise<BackupSummary> {
  const memoryRoot = await resolveDirectoryRoot(options.memoryRoot, "Memory");
  const workspaceRoot = options.includeWorkspace ? await resolveDirectoryRoot(options.workspaceRoot, "Workspace") : null;

  const now = options.now ?? new Date();
  const backupId = options.backupId ?? now.toISOString().replace(/[:.]/g, "-");
  if (!isSafeBackupId(backupId)) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Backup id is unsafe.");
  }

  const destinationInput = options.destinationRoot ?? path.join(memoryRoot, "backups", "system");
  const destinationRoot = await canonicalizeNearestExisting(destinationInput);
  const allowedRoots = [memoryRoot];
  for (const approvedRoot of options.approvedRoots ?? []) {
    try {
      allowedRoots.push(await canonicalizeNearestExisting(approvedRoot));
    } catch {
      // Unavailable approved roots cannot authorize a destination.
    }
  }
  if (!allowedRoots.some((allowedRoot) => isStrictlyInside(allowedRoot, destinationRoot))) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Backup destination must be inside the memory or an approved root.");
  }
  if (
    workspaceRoot &&
    (isSameOrInside(workspaceRoot, destinationRoot) || isSameOrInside(destinationRoot, workspaceRoot))
  ) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Backup destination must not overlap the workspace root.");
  }

  const backupDir = path.join(destinationRoot, backupId);
  if (!isStrictlyInside(destinationRoot, backupDir)) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Backup destination path is unsafe.");
  }
  if (await pathExists(backupDir)) {
    throw new BackupError("BACKUP_INVALID", "Backup destination already exists.");
  }

  let created = false;
  try {
    await fs.mkdir(destinationRoot, { recursive: true });
    await fs.mkdir(backupDir);
    created = true;

    const entries: BackupFileEntry[] = [];
    const memorySkip = new Set<string>([path.join(memoryRoot, "backups", "system"), destinationRoot]);
    await copyTreeWithManifest(memoryRoot, path.join(backupDir, "memory"), "memory", entries, memorySkip);
    if (workspaceRoot) {
      const workspaceSkip = new Set<string>([path.join(memoryRoot, "backups", "system"), destinationRoot]);
      await copyTreeWithManifest(workspaceRoot, path.join(backupDir, "workspace"), "workspace", entries, workspaceSkip);
    }

    const databaseDestination = path.join(backupDir, BACKUP_DATABASE_FILE);
    try {
      await options.dumpDatabase(databaseDestination);
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("DATABASE_DUMP_FAILED", "Could not dump the database.");
    }
    let databaseInfo;
    try {
      databaseInfo = await fs.lstat(databaseDestination);
    } catch {
      throw new BackupError("DATABASE_DUMP_FAILED", "Database dump was not created.");
    }
    if (databaseInfo.isSymbolicLink() || !databaseInfo.isFile()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Database dump must be a regular file.");
    }
    const databaseHash = await sha256File(databaseDestination);
    entries.push({
      scope: "database",
      path: BACKUP_DATABASE_FILE,
      sha256: databaseHash.sha256,
      size: databaseHash.size
    });

    let migrationInfo: { latestMigration: string | null; migrationCount: number };
    try {
      migrationInfo = await options.getMigrationInfo();
    } catch {
      throw new BackupError("BACKUP_INVALID", "Could not read database migration metadata.");
    }
    if (
      (migrationInfo.latestMigration !== null && migrationInfo.latestMigration.length === 0) ||
      !Number.isInteger(migrationInfo.migrationCount) ||
      migrationInfo.migrationCount < 0
    ) {
      throw new BackupError("BACKUP_INVALID", "Database migration metadata is invalid.");
    }

    const manifest: BackupManifest = BackupManifestSchema.parse({
      schemaVersion: BACKUP_SCHEMA_VERSION,
      id: backupId,
      createdAt: now.toISOString(),
      includeWorkspace: options.includeWorkspace,
      database: {
        dumpFile: BACKUP_DATABASE_FILE,
        latestMigration: migrationInfo.latestMigration,
        migrationCount: migrationInfo.migrationCount
      },
      files: entries
    });
    await fs.writeFile(path.join(backupDir, BACKUP_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    const resolvedBackupDir = await fs.realpath(backupDir);
    return summaryFromManifest(manifest, resolvedBackupDir);
  } catch (error) {
    if (created) {
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
    if (error instanceof BackupError) throw error;
    throw new BackupError("BACKUP_INVALID", "Could not create the backup.");
  }
}

export async function listBackups(memoryRoot: string): Promise<BackupSummary[]> {
  const systemDir = path.join(path.resolve(memoryRoot), "backups", "system");
  let entries;
  try {
    entries = await fs.readdir(systemDir, { withFileTypes: true });
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return [];
    throw new BackupError("BACKUP_INVALID", "Could not read system backups.");
  }
  const summaries: BackupSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      summaries.push(await inspectBackup(path.join(systemDir, entry.name)));
    } catch {
      // Malformed or incomplete backup directories are ignored when listing.
    }
  }
  return summaries.sort((left, right) => {
    const byCreated = right.createdAt.localeCompare(left.createdAt);
    return byCreated !== 0 ? byCreated : left.id.localeCompare(right.id);
  });
}

export async function inspectBackup(backupDir: string): Promise<BackupSummary> {
  const { manifest, resolvedDir } = await readManifest(backupDir);
  return summaryFromManifest(manifest, resolvedDir);
}

export async function verifyBackup(backupDir: string, options: VerifyBackupOptions = {}): Promise<BackupManifest> {
  const { manifest, resolvedDir } = await readManifest(backupDir);
  assertMigrationCompatible(manifest, options.knownMigrations);
  await verifyManifestFiles(manifest, resolvedDir);
  return manifest;
}

async function uniqueSiblingPath(root: string, suffix: string): Promise<string> {
  const base = `${root}.${suffix}`;
  let candidate = base;
  let counter = 2;
  while (await pathExists(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

async function copyPlainTree(source: string, destination: string): Promise<void> {
  const info = await fs.lstat(source);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new BackupError("BACKUP_PATH_UNSAFE", "Existing system backups must be a regular directory.");
  }
  await fs.mkdir(destination, { recursive: true });
  const names = (await fs.readdir(source)).sort();
  for (const name of names) {
    const sourcePath = path.join(source, name);
    const destinationPath = path.join(destination, name);
    const child = await fs.lstat(sourcePath);
    if (child.isSymbolicLink()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Existing system backups must not contain symbolic links.");
    }
    if (child.isDirectory()) {
      await copyPlainTree(sourcePath, destinationPath);
      continue;
    }
    if (!child.isFile()) {
      throw new BackupError("BACKUP_PATH_UNSAFE", "Existing system backups must contain only regular files.");
    }
    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.copyFile(sourcePath, destinationPath);
  }
}

async function copyIfExists(source: string, destination: string): Promise<void> {
  try {
    await fs.lstat(source);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return;
    throw error;
  }
  await copyPlainTree(source, destination);
}

async function populateStaging(
  resolvedBackupDir: string,
  stagingRoot: string,
  manifest: BackupManifest,
  scope: BackupScope
): Promise<void> {
  for (const entry of manifest.files) {
    if (entry.scope !== scope) continue;
    const source = await resolveSafeBackupFile(resolvedBackupDir, entry.scope, entry.path);
    const destination = path.join(stagingRoot, ...entry.path.split("/"));
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await copyFileVerified(source, destination, entry);
  }
}

async function verifyStagedEntries(stagingRoot: string, manifest: BackupManifest, scope: BackupScope): Promise<void> {
  for (const entry of manifest.files) {
    if (entry.scope !== scope) continue;
    const stagedPath = path.join(stagingRoot, ...entry.path.split("/"));
    let info;
    try {
      info = await fs.lstat(stagedPath);
    } catch {
      throw new BackupError("RESTORE_FAILED", "A restored file is missing.");
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new BackupError("RESTORE_FAILED", "Restored files must be regular files.");
    }
    const hashed = await sha256File(stagedPath);
    if (hashed.size !== entry.size || hashed.sha256 !== entry.sha256) {
      throw new BackupError("BACKUP_HASH_MISMATCH", "Restored files did not match the backup manifest.");
    }
  }
}

async function swapRoot(staging: string, root: string, stamp: string): Promise<string | null> {
  const preRestorePath = await uniqueSiblingPath(root, `pre-restore-${stamp}`);
  const hadExisting = await pathExists(root);
  if (hadExisting) {
    await fs.rename(root, preRestorePath);
  }
  try {
    await fs.rename(staging, root);
  } catch (error) {
    if (hadExisting) {
      await fs.rename(preRestorePath, root).catch(() => {});
    }
    throw error;
  }
  return hadExisting ? preRestorePath : null;
}

async function undoSwap(root: string, preRestorePath: string | null, stamp: string): Promise<void> {
  if (!(await pathExists(root))) {
    if (preRestorePath) await fs.rename(preRestorePath, root).catch(() => {});
    return;
  }
  if (!preRestorePath) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    return;
  }
  const failedPath = await uniqueSiblingPath(root, `restore-failed-${stamp}`);
  try {
    await fs.rename(root, failedPath);
    await fs.rename(preRestorePath, root);
  } finally {
    await fs.rm(failedPath, { recursive: true, force: true }).catch(() => {});
  }
}

export async function restoreFiles(backupDir: string, options: RestoreFilesOptions): Promise<RestoreFilesResult> {
  const { manifest, resolvedDir } = await readManifest(backupDir);
  await verifyManifestFiles(manifest, resolvedDir);
  if (options.restoreWorkspace && !manifest.includeWorkspace) {
    throw new BackupError("BACKUP_INVALID", "This backup does not include workspace files.");
  }

  const memoryRoot = await canonicalizeNearestExisting(options.memoryRoot);
  const workspaceRoot = await canonicalizeNearestExisting(options.workspaceRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const memoryStaging = await uniqueSiblingPath(memoryRoot, `restore-staging-${stamp}`);
  const workspaceStaging = options.restoreWorkspace
    ? await uniqueSiblingPath(workspaceRoot, `restore-staging-${stamp}`)
    : null;

  let memoryPreRestorePath: string | null = null;
  let workspacePreRestorePath: string | null = null;
  let swappedMemory = false;
  let swappedWorkspace = false;

  try {
    await fs.mkdir(path.dirname(memoryStaging), { recursive: true });
    await fs.mkdir(memoryStaging);
    await populateStaging(resolvedDir, memoryStaging, manifest, "memory");
    await copyIfExists(path.join(memoryRoot, "backups", "system"), path.join(memoryStaging, "backups", "system"));
    await verifyStagedEntries(memoryStaging, manifest, "memory");

    if (workspaceStaging) {
      await fs.mkdir(path.dirname(workspaceStaging), { recursive: true });
      await fs.mkdir(workspaceStaging);
      await populateStaging(resolvedDir, workspaceStaging, manifest, "workspace");
      await verifyStagedEntries(workspaceStaging, manifest, "workspace");
    }

    memoryPreRestorePath = await swapRoot(memoryStaging, memoryRoot, stamp);
    swappedMemory = true;
    if (workspaceStaging) {
      try {
        workspacePreRestorePath = await swapRoot(workspaceStaging, workspaceRoot, stamp);
        swappedWorkspace = true;
      } catch (error) {
        await undoSwap(memoryRoot, memoryPreRestorePath, stamp);
        swappedMemory = false;
        memoryPreRestorePath = null;
        throw error;
      }
    }
    return { memoryPreRestorePath, workspacePreRestorePath };
  } catch (error) {
    if (swappedWorkspace) {
      await undoSwap(workspaceRoot, workspacePreRestorePath, stamp);
      swappedWorkspace = false;
      workspacePreRestorePath = null;
    }
    if (swappedMemory) {
      await undoSwap(memoryRoot, memoryPreRestorePath, stamp);
      swappedMemory = false;
      memoryPreRestorePath = null;
    }
    await fs.rm(memoryStaging, { recursive: true, force: true }).catch(() => {});
    if (workspaceStaging) {
      await fs.rm(workspaceStaging, { recursive: true, force: true }).catch(() => {});
    }
    if (error instanceof BackupError) throw error;
    throw new BackupError("RESTORE_FAILED", "Could not restore files from the backup.");
  }
}

export async function rollbackRestoredFiles(
  result: RestoreFilesResult,
  options: RollbackRestoredFilesOptions
): Promise<void> {
  const memoryRoot = await canonicalizeNearestExisting(options.memoryRoot);
  const workspaceRoot = await canonicalizeNearestExisting(options.workspaceRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  async function revert(root: string, preRestorePath: string | null): Promise<void> {
    if (preRestorePath) {
      if (!(await pathExists(preRestorePath))) {
        throw new BackupError("RESTORE_FAILED", "The retained pre-restore directory is unavailable.");
      }
      if (await pathExists(root)) {
        const failedPath = await uniqueSiblingPath(root, `restore-failed-${stamp}`);
        await fs.rename(root, failedPath);
        try {
          await fs.rename(preRestorePath, root);
        } finally {
          await fs.rm(failedPath, { recursive: true, force: true }).catch(() => {});
        }
      } else {
        await fs.rename(preRestorePath, root);
      }
      return;
    }
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }

  await revert(memoryRoot, result.memoryPreRestorePath);
  if (options.restoreWorkspace) {
    await revert(workspaceRoot, result.workspacePreRestorePath);
  }
}

export interface ParsedPostgresConnection {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parsePostgresConnection(databaseUrl: string): ParsedPostgresConnection {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new BackupError("RESTORE_FAILED", "The database connection is invalid.");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new BackupError("RESTORE_FAILED", "The database connection is invalid.");
  }
  const host = parsed.hostname;
  const port = parsed.port.length > 0 ? parsed.port : "5432";
  const user = safeDecode(parsed.username);
  const password = safeDecode(parsed.password);
  const database = safeDecode(parsed.pathname.replace(/^\//, ""));
  if (!host || !user || !database) {
    throw new BackupError("RESTORE_FAILED", "The database connection is incomplete.");
  }
  return { host, port, user, password, database };
}

export async function findRepoRoot(start = process.cwd()): Promise<string> {
  let current = path.resolve(start);
  while (true) {
    try {
      await fs.access(path.join(current, "pnpm-workspace.yaml"));
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(start);
      current = parent;
    }
  }
}

async function updateEnvDatabaseUrl(envFilePath: string, databaseUrl: string): Promise<void> {
  const tempPath = path.join(path.dirname(envFilePath), `.env.tmp-${randomBytes(6).toString("hex")}`);
  try {
    const content = await fs.readFile(envFilePath, "utf8");
    const newline = content.includes("\r\n") ? "\r\n" : "\n";
    const hasTrailingNewline = content.endsWith("\n");
    const lines = content.split(/\r?\n/);
    if (hasTrailingNewline) lines.pop();
    let replaced = false;
    const nextLines = lines.map((line) => {
      const match = /^(\s*(?:export\s+)?)["']?DATABASE_URL["']?\s*=/.exec(line);
      if (!match) return line;
      replaced = true;
      return `${match[1]}DATABASE_URL=${databaseUrl}`;
    });
    if (!replaced) {
      nextLines.push(`DATABASE_URL=${databaseUrl}`);
    }
    const info = await fs.stat(envFilePath).catch(() => null);
    const nextContent = nextLines.join(newline) + (hasTrailingNewline ? newline : "");
    await fs.writeFile(tempPath, nextContent, info ? { mode: info.mode & 0o777 } : undefined);
    await fs.rename(tempPath, envFilePath);
  } catch {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw new BackupError("ENV_UPDATE_FAILED", "Could not update the database connection in .env.");
  }
}

export async function assertRestoreTargetAvailable(
  options: Pick<RestoreDatabaseOptions, "env" | "runCommand">
): Promise<void> {
  const connection = parsePostgresConnection(options.env.DATABASE_URL);
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const pgEnv: Record<string, string | undefined> = { PGPASSWORD: connection.password };
  const maintenanceArgs = [
    "-h",
    connection.host,
    "-p",
    connection.port,
    "-U",
    connection.user,
    "-d",
    "postgres"
  ];
  try {
    const existing = await runCommand(
      "psql",
      [...maintenanceArgs, "-tAc", `SELECT 1 FROM pg_database WHERE datname = '${RESTORE_DATABASE_NAME}'`],
      { env: pgEnv }
    );
    if (existing.stdout.trim() === "1") {
      throw new BackupError("RESTORE_TARGET_EXISTS", "The restore database already exists.");
    }
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError("RESTORE_FAILED", "Could not check the restore database target.");
  }
}

export async function restoreDatabase(
  backupDir: string,
  options: RestoreDatabaseOptions
): Promise<RestoreDatabaseResult> {
  const { manifest, resolvedDir } = await readManifest(backupDir);
  assertMigrationCompatible(manifest, options.knownMigrations);
  await verifyManifestFiles(manifest, resolvedDir);

  const connection = parsePostgresConnection(options.env.DATABASE_URL);
  const restoredUrl = new URL(options.env.DATABASE_URL);
  restoredUrl.pathname = `/${RESTORE_DATABASE_NAME}`;
  const restoredDatabaseUrl = restoredUrl.toString();
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const pgEnv: Record<string, string | undefined> = { PGPASSWORD: connection.password };
  const connectionArgs = ["-h", connection.host, "-p", connection.port, "-U", connection.user];
  const maintenanceArgs = [...connectionArgs, "-d", "postgres"];
  const dumpFile = path.join(resolvedDir, BACKUP_DATABASE_FILE);
  const repoRoot = await findRepoRoot();
  const switched = Boolean(options.switchConnection);
  const envFilePath = options.envFilePath ?? path.join(repoRoot, ".env");

  if (switched) {
    try {
      await fs.access(envFilePath, fsConstants.R_OK | fsConstants.W_OK);
      await fs.access(path.dirname(envFilePath), fsConstants.W_OK);
    } catch {
      throw new BackupError("ENV_UPDATE_FAILED", "Could not update the database connection in .env.");
    }
  }

  let created = false;
  try {
    await assertRestoreTargetAvailable({ env: options.env, runCommand });
    await runCommand("createdb", [...connectionArgs, RESTORE_DATABASE_NAME], { env: pgEnv });
    created = true;
    await runCommand(
      "psql",
      [...connectionArgs, "-d", RESTORE_DATABASE_NAME, "--set", "ON_ERROR_STOP=1"],
      { env: pgEnv, stdinFile: dumpFile }
    );
    await runCommand(
      "pnpm",
      ["--dir", repoRoot, "--filter", "@fuse/database", "exec", "prisma", "migrate", "deploy"],
      { env: { DATABASE_URL: restoredDatabaseUrl }, cwd: repoRoot }
    );
    if (switched) {
      await updateEnvDatabaseUrl(envFilePath, restoredDatabaseUrl);
    }
  } catch (error) {
    if (created) {
      await runCommand("psql", [...maintenanceArgs, "-c", `DROP DATABASE IF EXISTS "${RESTORE_DATABASE_NAME}"`], {
        env: pgEnv
      }).catch(() => {});
    }
    if (error instanceof BackupError) throw error;
    throw new BackupError("RESTORE_FAILED", "Could not restore the database from the backup.");
  }

  return { databaseName: RESTORE_DATABASE_NAME, switched, restartRequired: switched };
}
