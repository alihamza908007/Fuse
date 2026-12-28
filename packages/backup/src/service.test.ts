import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AppEnv } from "@fuse/config";
import { BackupError, type BackupCommandRunner, type BackupManifest } from "./types";
import {
  createBackup,
  defaultCommandRunner,
  inspectBackup,
  listBackups,
  restoreDatabase,
  restoreFiles,
  rollbackRestoredFiles,
  verifyBackup
} from "./service";

const FIXED_NOW = new Date("2026-12-24T12:00:00.000Z");
const MIGRATION = "20261216120000_extension_foreign_keys";
const MIGRATIONS = ["20261210120000_proactivity", MIGRATION];

const temps: string[] = [];

async function tempDir(prefix = "fuse-backup-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function writeFile(root: string, relative: string, content: string | Buffer): Promise<void> {
  const target = path.join(root, ...relative.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

async function makeRoots(): Promise<{ base: string; memoryRoot: string; workspaceRoot: string }> {
  const base = await tempDir();
  const memoryRoot = path.join(base, "memory");
  const workspaceRoot = path.join(base, "workspace");
  await fs.mkdir(memoryRoot, { recursive: true });
  await fs.mkdir(workspaceRoot, { recursive: true });
  return { base, memoryRoot, workspaceRoot };
}

function dump(content = "-- dump\n") {
  return vi.fn(async (destinationFile: string) => {
    await fs.mkdir(path.dirname(destinationFile), { recursive: true });
    await fs.writeFile(destinationFile, content);
  });
}

function baseCreateOptions(memoryRoot: string, workspaceRoot: string) {
  return {
    memoryRoot,
    workspaceRoot,
    includeWorkspace: false,
    now: FIXED_NOW,
    backupId: "2026-12-24T12-00-00-000Z",
    dumpDatabase: dump(),
    getMigrationInfo: async () => ({ latestMigration: MIGRATION, migrationCount: 17 })
  };
}

function fakeRunner(onCall?: (command: string, args: string[], options?: { env?: Record<string, string | undefined>; cwd?: string; stdinFile?: string }) => Promise<{ stdout: string; stderr: string }> | undefined) {
  const calls: Array<{
    command: string;
    args: string[];
    env?: Record<string, string | undefined>;
    cwd?: string;
    stdinFile?: string;
  }> = [];
  const runCommand: BackupCommandRunner = async (command, args, options) => {
    calls.push({ command, args, env: options?.env, cwd: options?.cwd, stdinFile: options?.stdinFile });
    const handled = onCall?.(command, args, options);
    if (handled) return handled;
    return { stdout: "", stderr: "" };
  };
  return { runCommand, calls };
}

function databaseEnv(): AppEnv {
  return {
    DATABASE_URL: "postgresql://fuse:supersecret@127.0.0.1:55432/fuse"
  } as AppEnv;
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("createBackup / inspect / list / verify", () => {
  it("creates a memory-only backup with manifest hashes, migration metadata and skips system backups", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    await writeFile(memoryRoot, "memory/daily/2026-12-24.md", "daily note");
    await writeFile(memoryRoot, "backups/system/old/manifest.json", "old sentinel");
    await writeFile(workspaceRoot, "README.md", "workspace file");
    const dumpDatabase = dump("-- dump\n");

    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), dumpDatabase });

    expect(summary).toMatchObject({
      id: "2026-12-24T12-00-00-000Z",
      createdAt: FIXED_NOW.toISOString(),
      includeWorkspace: false,
      latestMigration: MIGRATION,
      migrationCount: 17,
      fileCount: 3
    });
    expect(summary.totalBytes).toBe(Buffer.byteLength("user profile") + Buffer.byteLength("daily note") + Buffer.byteLength("-- dump\n"));
    expect(dumpDatabase).toHaveBeenCalledTimes(1);
    expect(summary.backupDir).toBe(await fs.realpath(path.join(memoryRoot, "backups", "system", summary.id)));

    const manifest = JSON.parse(await fs.readFile(path.join(summary.backupDir, "manifest.json"), "utf8")) as BackupManifest;
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.id).toBe(summary.id);
    expect(manifest.includeWorkspace).toBe(false);
    expect(manifest.database).toEqual({ dumpFile: "database.sql", latestMigration: MIGRATION, migrationCount: 17 });
    expect(manifest.files.map((file) => `${file.scope}:${file.path}`).sort()).toEqual([
      "database:database.sql",
      "memory:USER.md",
      "memory:memory/daily/2026-12-24.md"
    ]);
    expect(manifest.files.find((file) => file.path === "USER.md")).toMatchObject({ scope: "memory", sha256: sha256("user profile"), size: 12 });
    expect(manifest.files.find((file) => file.scope === "database")).toMatchObject({ path: "database.sql", sha256: sha256("-- dump\n") });
    await expect(fs.readFile(path.join(summary.backupDir, "database.sql"), "utf8")).resolves.toBe("-- dump\n");
    await expect(fs.readFile(path.join(summary.backupDir, "memory", "USER.md"), "utf8")).resolves.toBe("user profile");
    await expect(fs.access(path.join(summary.backupDir, "memory", "backups"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.access(path.join(summary.backupDir, "workspace"))).rejects.toMatchObject({ code: "ENOENT" });

    await expect(inspectBackup(summary.backupDir)).resolves.toEqual(summary);
    await expect(listBackups(memoryRoot)).resolves.toEqual([summary]);
    const verified = await verifyBackup(summary.backupDir, { knownMigrations: MIGRATIONS });
    expect(verified.id).toBe(summary.id);
  });

  it("includes workspace files when requested and supports a validated custom destination", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    await writeFile(workspaceRoot, "notes/todo.md", "todo");
    const approvedRoot = path.join(base, "approved");
    await fs.mkdir(approvedRoot, { recursive: true });
    const destinationRoot = path.join(approvedRoot, "backups");
    const options = baseCreateOptions(memoryRoot, workspaceRoot);
    const summary = await createBackup({
      ...options,
      includeWorkspace: true,
      destinationRoot,
      approvedRoots: [approvedRoot]
    });

    expect(summary.includeWorkspace).toBe(true);
    expect(summary.fileCount).toBe(3);
    const manifest = await verifyBackup(summary.backupDir, { knownMigrations: MIGRATIONS });
    expect(manifest.files.map((file) => `${file.scope}:${file.path}`).sort()).toEqual([
      "database:database.sql",
      "memory:USER.md",
      "workspace:notes/todo.md"
    ]);
    await expect(fs.readFile(path.join(summary.backupDir, "workspace", "notes", "todo.md"), "utf8")).resolves.toBe("todo");
  });

  it("rejects a custom destination outside memory or approved roots", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    const outside = await tempDir("fuse-outside-");
    await expect(
      createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), destinationRoot: outside })
    ).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE", name: "BackupError" });
  });

  it("rejects a backup destination that overlaps the workspace root", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    await writeFile(workspaceRoot, "notes/todo.md", "todo");
    await expect(
      createBackup({
        ...baseCreateOptions(memoryRoot, workspaceRoot),
        includeWorkspace: true,
        workspaceRoot: base
      })
    ).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE", name: "BackupError" });
    await expect(fs.access(path.join(memoryRoot, "backups", "system", "2026-12-24T12-00-00-000Z"))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("rejects symlinks in backup sources and cleans up the partial backup", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const outside = await tempDir("fuse-external-");
    await writeFile(outside, "secret.txt", "secret");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(memoryRoot, "link.txt"));

    await expect(createBackup(baseCreateOptions(memoryRoot, workspaceRoot))).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE" });
    await expect(fs.access(path.join(memoryRoot, "backups", "system", "2026-12-24T12-00-00-000Z"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("sanitizes dump failures and removes the partial backup directory", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const dumpDatabase = vi.fn(async () => {
      throw new Error("pg_dump failed for postgresql://fuse:supersecret@localhost/fuse");
    });

    await expect(
      createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), dumpDatabase })
    ).rejects.toMatchObject({ code: "DATABASE_DUMP_FAILED", name: "BackupError" });
    try {
      await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), dumpDatabase });
    } catch (error) {
      expect(error).toBeInstanceOf(BackupError);
      expect((error as Error).message).not.toContain("supersecret");
      expect((error as Error).message).not.toContain("postgresql://");
    }
    await expect(fs.access(path.join(memoryRoot, "backups", "system", "2026-12-24T12-00-00-000Z"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists backups newest first and ignores malformed backup directories", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const first = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), backupId: "backup-a", now: new Date("2026-12-24T10:00:00.000Z") });
    const second = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), backupId: "backup-b", now: new Date("2026-12-24T11:00:00.000Z") });
    await writeFile(memoryRoot, "backups/system/broken/manifest.json", "{not json");

    const listed = await listBackups(memoryRoot);
    expect(listed.map((item) => item.id)).toEqual([second.id, first.id]);
  });
});

describe("verifyBackup hardening", () => {
  it("detects tampered file contents and missing files", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));

    await fs.writeFile(path.join(summary.backupDir, "memory", "USER.md"), "user profila");
    await expect(verifyBackup(summary.backupDir)).rejects.toMatchObject({ code: "BACKUP_HASH_MISMATCH" });

    await fs.rm(path.join(summary.backupDir, "memory", "USER.md"));
    await expect(verifyBackup(summary.backupDir)).rejects.toMatchObject({ code: "BACKUP_INVALID" });
  });

  it("rejects unsafe manifest paths and mismatched backup ids", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));
    const manifestPath = path.join(summary.backupDir, "manifest.json");
    const original = await fs.readFile(manifestPath, "utf8");

    const unsafe = JSON.parse(original) as BackupManifest;
    unsafe.files[0] = { ...unsafe.files[0]!, path: "../escape.txt" };
    await fs.writeFile(manifestPath, JSON.stringify(unsafe));
    await expect(verifyBackup(summary.backupDir)).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE" });

    const absolute = JSON.parse(original) as BackupManifest;
    absolute.files[0] = { ...absolute.files[0]!, path: "/etc/passwd" };
    await fs.writeFile(manifestPath, JSON.stringify(absolute));
    await expect(verifyBackup(summary.backupDir)).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE" });

    const wrongId = JSON.parse(original) as BackupManifest;
    wrongId.id = "different-id";
    await fs.writeFile(manifestPath, JSON.stringify(wrongId));
    await expect(verifyBackup(summary.backupDir)).rejects.toMatchObject({ code: "BACKUP_INVALID" });
  });

  it("rejects backups whose migration is not known to the current database", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));

    await expect(verifyBackup(summary.backupDir, { knownMigrations: ["20261210120000_proactivity"] })).rejects.toMatchObject({
      code: "BACKUP_INCOMPATIBLE"
    });
    await expect(verifyBackup(summary.backupDir, { knownMigrations: MIGRATIONS })).resolves.toMatchObject({ id: summary.id });
  });

  it("rejects symlinked intermediate directories inside a backup", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "notes/private.md", "user profile");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));
    const outside = await tempDir("fuse-outside-dir-");
    await writeFile(outside, "private.md", "user profile");
    await fs.rm(path.join(summary.backupDir, "memory", "notes"), { recursive: true });
    await fs.symlink(outside, path.join(summary.backupDir, "memory", "notes"));

    await expect(verifyBackup(summary.backupDir, { knownMigrations: MIGRATIONS })).rejects.toMatchObject({
      code: "BACKUP_PATH_UNSAFE"
    });
    await expect(
      restoreFiles(summary.backupDir, { memoryRoot, workspaceRoot, restoreWorkspace: false })
    ).rejects.toMatchObject({ code: "BACKUP_PATH_UNSAFE" });
    await expect(fs.readFile(path.join(memoryRoot, "notes", "private.md"), "utf8")).resolves.toBe("user profile");
  });
});

describe("restoreFiles", () => {
  it("restores memory and workspace, retains pre-restore trees, and preserves existing system backups", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original profile");
    await writeFile(memoryRoot, "memory/daily/day.md", "original daily");
    await writeFile(workspaceRoot, "README.md", "original workspace");
    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), includeWorkspace: true });
    const backupMarker = path.join(memoryRoot, "backups", "system", "marker.txt");
    await writeFile(memoryRoot, "backups/system/marker.txt", "keep me");

    await writeFile(memoryRoot, "USER.md", "changed profile");
    await writeFile(memoryRoot, "extra.md", "should disappear");
    await writeFile(workspaceRoot, "README.md", "changed workspace");
    await writeFile(workspaceRoot, "extra-workspace.md", "should disappear too");

    const result = await restoreFiles(summary.backupDir, { memoryRoot, workspaceRoot, restoreWorkspace: true });

    await expect(fs.readFile(path.join(memoryRoot, "USER.md"), "utf8")).resolves.toBe("original profile");
    await expect(fs.readFile(path.join(memoryRoot, "memory/daily/day.md"), "utf8")).resolves.toBe("original daily");
    await expect(fs.access(path.join(memoryRoot, "extra.md"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.readFile(backupMarker, "utf8")).resolves.toBe("keep me");
    await expect(fs.access(path.join(memoryRoot, "backups", "system", summary.id, "manifest.json"))).resolves.toBeUndefined();
    await expect(fs.readFile(path.join(workspaceRoot, "README.md"), "utf8")).resolves.toBe("original workspace");
    await expect(fs.access(path.join(workspaceRoot, "extra-workspace.md"))).rejects.toMatchObject({ code: "ENOENT" });

    expect(result.memoryPreRestorePath).toBeTruthy();
    expect(result.workspacePreRestorePath).toBeTruthy();
    await expect(fs.readFile(path.join(result.memoryPreRestorePath!, "USER.md"), "utf8")).resolves.toBe("changed profile");
    await expect(fs.readFile(path.join(result.memoryPreRestorePath!, "extra.md"), "utf8")).resolves.toBe("should disappear");
    await expect(fs.readFile(path.join(result.workspacePreRestorePath!, "README.md"), "utf8")).resolves.toBe("changed workspace");
    const leftovers = (await fs.readdir(base)).filter((name) => name.includes(".restore-staging-"));
    expect(leftovers).toEqual([]);
  });

  it("can roll back a completed restore to the retained pre-restore trees", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original profile");
    await writeFile(workspaceRoot, "README.md", "original workspace");
    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), includeWorkspace: true });
    await writeFile(memoryRoot, "USER.md", "changed profile");
    await writeFile(workspaceRoot, "README.md", "changed workspace");

    const result = await restoreFiles(summary.backupDir, { memoryRoot, workspaceRoot, restoreWorkspace: true });
    await rollbackRestoredFiles(result, { memoryRoot, workspaceRoot, restoreWorkspace: true });

    await expect(fs.readFile(path.join(memoryRoot, "USER.md"), "utf8")).resolves.toBe("changed profile");
    await expect(fs.readFile(path.join(workspaceRoot, "README.md"), "utf8")).resolves.toBe("changed workspace");
    const leftovers = (await fs.readdir(base)).filter((name) => name.includes(".pre-restore-") || name.includes("restore-failed-"));
    expect(leftovers).toEqual([]);
  });

  it("restores through symlinked root paths without replacing the link itself", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original profile");
    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), includeWorkspace: true });
    await writeFile(memoryRoot, "USER.md", "changed profile");
    const memoryLink = path.join(base, "memory-link");
    await fs.symlink(memoryRoot, memoryLink);

    const result = await restoreFiles(summary.backupDir, {
      memoryRoot: memoryLink,
      workspaceRoot,
      restoreWorkspace: false
    });

    const linkInfo = await fs.lstat(memoryLink);
    expect(linkInfo.isSymbolicLink()).toBe(true);
    const canonicalMemoryRoot = await fs.realpath(memoryRoot);
    await expect(fs.readFile(path.join(canonicalMemoryRoot, "USER.md"), "utf8")).resolves.toBe("original profile");
    expect(result.memoryPreRestorePath?.startsWith(`${canonicalMemoryRoot}.pre-restore-`)).toBe(true);
    await expect(fs.readFile(path.join(result.memoryPreRestorePath!, "USER.md"), "utf8")).resolves.toBe("changed profile");
  });

  it("leaves workspace untouched when restoreWorkspace is false", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original");
    await writeFile(workspaceRoot, "README.md", "original workspace");
    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), includeWorkspace: true });
    await writeFile(workspaceRoot, "README.md", "changed workspace");

    const result = await restoreFiles(summary.backupDir, { memoryRoot, workspaceRoot, restoreWorkspace: false });
    expect(result.workspacePreRestorePath).toBeNull();
    await expect(fs.readFile(path.join(workspaceRoot, "README.md"), "utf8")).resolves.toBe("changed workspace");
  });

  it("rejects workspace restore when the backup excluded workspace without touching memory", async () => {
    const { memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));
    await writeFile(memoryRoot, "USER.md", "changed");

    await expect(
      restoreFiles(summary.backupDir, { memoryRoot, workspaceRoot, restoreWorkspace: true })
    ).rejects.toMatchObject({ code: "BACKUP_INVALID" });
    await expect(fs.readFile(path.join(memoryRoot, "USER.md"), "utf8")).resolves.toBe("changed");
  });

  it("leaves the original memory tree in place when staging fails before swap", async () => {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "original");
    const summary = await createBackup({ ...baseCreateOptions(memoryRoot, workspaceRoot), includeWorkspace: true });
    await writeFile(memoryRoot, "USER.md", "changed");

    const readOnlyParent = path.join(base, "read-only");
    await fs.mkdir(readOnlyParent);
    await fs.chmod(readOnlyParent, 0o555);
    try {
      await expect(
        restoreFiles(summary.backupDir, {
          memoryRoot,
          workspaceRoot: path.join(readOnlyParent, "workspace"),
          restoreWorkspace: true
        })
      ).rejects.toMatchObject({ code: "RESTORE_FAILED" });
      await expect(fs.readFile(path.join(memoryRoot, "USER.md"), "utf8")).resolves.toBe("changed");
      const staging = (await fs.readdir(base)).filter((name) => name.includes(".restore-staging-"));
      expect(staging).toEqual([]);
    } finally {
      await fs.chmod(readOnlyParent, 0o755);
    }
  });
});

describe("restoreDatabase", () => {
  async function backupForDatabase() {
    const { base, memoryRoot, workspaceRoot } = await makeRoots();
    await writeFile(memoryRoot, "USER.md", "user profile");
    const summary = await createBackup(baseCreateOptions(memoryRoot, workspaceRoot));
    const envFilePath = path.join(base, ".env");
    const originalEnv = [
      "DATABASE_URL=postgresql://fuse:supersecret@127.0.0.1:55432/fuse",
      "FUSE_DB_PORT=55432",
      "OTHER=keep"
    ].join("\n") + "\n";
    await fs.writeFile(envFilePath, originalEnv);
    return { summary, envFilePath, originalEnv };
  }

  it("restores into a fresh fuse_restore database, runs migrations, and leaves .env unchanged unless switching", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner();

    const result = await restoreDatabase(summary.backupDir, {
      env: databaseEnv(),
      knownMigrations: MIGRATIONS,
      envFilePath,
      switchConnection: false,
      runCommand
    });

    expect(result).toEqual({ databaseName: "fuse_restore", switched: false, restartRequired: false });
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
    expect(calls.map((call) => call.command)).toEqual(["psql", "createdb", "psql", "pnpm"]);
    expect(calls[0]?.args).toEqual(["-h", "127.0.0.1", "-p", "55432", "-U", "fuse", "-d", "postgres", "-tAc", "SELECT 1 FROM pg_database WHERE datname = 'fuse_restore'"]);
    expect(calls[0]?.env).toMatchObject({ PGPASSWORD: "supersecret" });
    expect(calls[1]?.args).toEqual(["-h", "127.0.0.1", "-p", "55432", "-U", "fuse", "fuse_restore"]);
    expect(calls[2]?.args).toContain("--set");
    expect(calls[2]?.args).toContain("ON_ERROR_STOP=1");
    expect(calls[2]?.args).not.toContain("-f");
    expect(calls[2]?.stdinFile).toBe(path.join(summary.backupDir, "database.sql"));
    expect(calls[2]?.env).toMatchObject({ PGPASSWORD: "supersecret" });
    expect(calls[3]?.args).toEqual(expect.arrayContaining(["--filter", "@fuse/database", "exec", "prisma", "migrate", "deploy"]));
    const migrateUrl = new URL(calls[3]?.env?.DATABASE_URL ?? "");
    expect(migrateUrl.pathname).toBe("/fuse_restore");
    expect(calls[3]?.env?.DATABASE_URL).toContain("supersecret");
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain("supersecret");
    }
    expect(JSON.stringify(result)).not.toContain("supersecret");
    expect(JSON.stringify(result)).not.toContain("postgresql://");
  });

  it("switches DATABASE_URL atomically in .env when requested while preserving other lines", async () => {
    const { summary, envFilePath } = await backupForDatabase();
    const { runCommand } = fakeRunner();

    const result = await restoreDatabase(summary.backupDir, {
      env: databaseEnv(),
      knownMigrations: MIGRATIONS,
      envFilePath,
      switchConnection: true,
      runCommand
    });

    expect(result).toEqual({ databaseName: "fuse_restore", switched: true, restartRequired: true });
    const lines = (await fs.readFile(envFilePath, "utf8")).split("\n");
    expect(lines).toContain("FUSE_DB_PORT=55432");
    expect(lines).toContain("OTHER=keep");
    const databaseLine = lines.find((line) => line.startsWith("DATABASE_URL="));
    expect(databaseLine).toBeTruthy();
    expect(new URL(databaseLine!.slice("DATABASE_URL=".length)).pathname).toBe("/fuse_restore");
    const leftovers = (await fs.readdir(path.dirname(envFilePath))).filter((name) => name.startsWith(".env.tmp-"));
    expect(leftovers).toEqual([]);
  });

  it("rewrites export-prefixed, quoted and CRLF DATABASE_URL entries without leaving duplicates", async () => {
    const { summary, envFilePath } = await backupForDatabase();
    await fs.writeFile(
      envFilePath,
      ["# keep", 'export DATABASE_URL="postgresql://old/fuse"', "DATABASE_URL = postgresql://old/two", "OTHER=keep"].join("\r\n") + "\r\n"
    );
    const { runCommand } = fakeRunner();

    await restoreDatabase(summary.backupDir, {
      env: databaseEnv(),
      knownMigrations: MIGRATIONS,
      envFilePath,
      switchConnection: true,
      runCommand
    });

    const content = await fs.readFile(envFilePath, "utf8");
    expect(content.endsWith("\r\n")).toBe(true);
    expect(content.replaceAll("\r\n", "")).not.toContain("\n");
    const lines = content.split("\r\n").filter((line) => line.length > 0);
    expect(lines[0]).toBe("# keep");
    expect(lines[3]).toBe("OTHER=keep");
    const databaseLines = lines.filter((line) => /DATABASE_URL\s*=/.test(line));
    expect(databaseLines).toHaveLength(2);
    for (const line of databaseLines) {
      expect(new URL(line.slice(line.indexOf("=") + 1)).pathname).toBe("/fuse_restore");
    }
  });

  it("refuses to overwrite an existing fuse_restore database", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner((command, args) => {
      if (command === "psql" && args.includes("-tAc")) return Promise.resolve({ stdout: "1\n", stderr: "" });
      return undefined;
    });

    await expect(
      restoreDatabase(summary.backupDir, {
        env: databaseEnv(),
        knownMigrations: MIGRATIONS,
        envFilePath,
        switchConnection: true,
        runCommand
      })
    ).rejects.toMatchObject({ code: "RESTORE_TARGET_EXISTS" });
    expect(calls.map((call) => call.command)).toEqual(["psql"]);
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
  });

  it("rejects incompatible migrations before running any database command", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner();

    await expect(
      restoreDatabase(summary.backupDir, {
        env: databaseEnv(),
        knownMigrations: ["20261210120000_proactivity"],
        envFilePath,
        switchConnection: true,
        runCommand
      })
    ).rejects.toMatchObject({ code: "BACKUP_INCOMPATIBLE" });
    expect(calls).toEqual([]);
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
  });

  it("sanitizes command failures, cleans up a partially created restore database, and leaves .env unchanged", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner((command, _args, options) => {
      if (command === "psql" && options?.stdinFile) {
        return Promise.reject(new Error("psql failed: supersecret postgresql://fuse:supersecret@127.0.0.1/fuse"));
      }
      return undefined;
    });

    let caught: unknown;
    try {
      await restoreDatabase(summary.backupDir, {
        env: databaseEnv(),
        knownMigrations: MIGRATIONS,
        envFilePath,
        switchConnection: true,
        runCommand
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BackupError);
    expect(caught).toMatchObject({ code: "RESTORE_FAILED" });
    expect((caught as Error).message).not.toContain("supersecret");
    expect((caught as Error).message).not.toContain("postgresql://");
    expect(calls.map((call) => call.command)).toEqual(["psql", "createdb", "psql", "psql"]);
    expect(calls[3]?.args).toContain('DROP DATABASE IF EXISTS "fuse_restore"');
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
  });

  it("drops the restored database when the .env switch fails and never leaks credentials", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner();

    let caught: unknown;
    try {
      await restoreDatabase(summary.backupDir, {
        env: databaseEnv(),
        knownMigrations: MIGRATIONS,
        envFilePath: path.dirname(envFilePath),
        switchConnection: true,
        runCommand
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ code: "ENV_UPDATE_FAILED" });
    expect((caught as Error).message).not.toContain("supersecret");
    expect(calls.map((call) => call.command)).toEqual(["psql", "createdb", "psql", "pnpm", "psql"]);
    expect(calls[4]?.args).toContain('DROP DATABASE IF EXISTS "fuse_restore"');
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
  });

  it("rejects an unwritable .env target before creating the restore database", async () => {
    const { summary, envFilePath, originalEnv } = await backupForDatabase();
    const { runCommand, calls } = fakeRunner();

    await expect(
      restoreDatabase(summary.backupDir, {
        env: databaseEnv(),
        knownMigrations: MIGRATIONS,
        envFilePath: path.join(path.dirname(envFilePath), "missing", ".env"),
        switchConnection: true,
        runCommand
      })
    ).rejects.toMatchObject({ code: "ENV_UPDATE_FAILED" });
    expect(calls).toEqual([]);
    await expect(fs.readFile(envFilePath, "utf8")).resolves.toBe(originalEnv);
  });
});

describe("defaultCommandRunner", () => {
  it("streams stdin and stdout through files without buffering large output", async () => {
    const dir = await tempDir();
    const inputFile = path.join(dir, "input.sql");
    const outputFile = path.join(dir, "output.sql");
    await fs.writeFile(inputFile, "SELECT 1;\n");

    const result = await defaultCommandRunner(
      process.execPath,
      ["-e", "process.stdin.pipe(process.stdout)"],
      { stdinFile: inputFile, stdoutFile: outputFile }
    );

    expect(result.stdout).toBe("");
    await expect(fs.readFile(outputFile, "utf8")).resolves.toBe("SELECT 1;\n");
  });
});
