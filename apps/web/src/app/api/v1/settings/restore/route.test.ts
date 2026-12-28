import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  assertSystemRestoreTargetAvailableMock,
  inspectSystemBackupMock,
  verifySystemBackupMock,
  restoreSystemFilesMock,
  restoreSystemDatabaseMock,
  rollbackSystemFilesMock,
  recordAuditEventMock
} = vi.hoisted(() => ({
  assertSystemRestoreTargetAvailableMock: vi.fn(),
  inspectSystemBackupMock: vi.fn(),
  verifySystemBackupMock: vi.fn(),
  restoreSystemFilesMock: vi.fn(),
  restoreSystemDatabaseMock: vi.fn(),
  rollbackSystemFilesMock: vi.fn(),
  recordAuditEventMock: vi.fn()
}));

vi.mock("@fuse/database", () => ({
  db: {},
  recordAuditEvent: recordAuditEventMock
}));

vi.mock("@fuse/backup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fuse/backup")>();
  return {
    ...actual,
    assertSystemRestoreTargetAvailable: assertSystemRestoreTargetAvailableMock,
    inspectSystemBackup: inspectSystemBackupMock,
    verifySystemBackup: verifySystemBackupMock,
    restoreSystemFiles: restoreSystemFilesMock,
    restoreSystemDatabase: restoreSystemDatabaseMock,
    rollbackSystemFiles: rollbackSystemFilesMock
  };
});

import { BackupError } from "@fuse/backup";
import { POST } from "./route";

const ORIGIN = "http://127.0.0.1:3210";
const SUMMARY = {
  id: "backup-1",
  createdAt: "2026-12-24T12:00:00.000Z",
  includeWorkspace: true,
  fileCount: 4,
  totalBytes: 2048,
  latestMigration: "m1",
  migrationCount: 17,
  backupDir: "/tmp/Fuse-Memory/backups/system/backup-1"
};
const MANIFEST = {
  schemaVersion: 1,
  id: "backup-1",
  createdAt: "2026-12-24T12:00:00.000Z",
  includeWorkspace: true,
  database: { dumpFile: "database.sql", latestMigration: "m1", migrationCount: 17 },
  files: []
};

function request(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings/restore`, {
    method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("POST /api/v1/settings/restore", () => {
  beforeEach(() => {
    assertSystemRestoreTargetAvailableMock.mockReset();
    inspectSystemBackupMock.mockReset().mockResolvedValue(SUMMARY);
    verifySystemBackupMock.mockReset().mockResolvedValue(MANIFEST);
    restoreSystemFilesMock.mockReset().mockResolvedValue({
      memoryPreRestorePath: "/tmp/memory.pre-restore-1",
      workspacePreRestorePath: null
    });
    restoreSystemDatabaseMock.mockReset().mockResolvedValue({
      databaseName: "fuse_restore",
      switched: false,
      restartRequired: false
    });
    rollbackSystemFilesMock.mockReset().mockResolvedValue(undefined);
    recordAuditEventMock.mockReset().mockResolvedValue(undefined);
  });

  it("rejects cross-origin requests without validating or restoring", async () => {
    const response = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(inspectSystemBackupMock).not.toHaveBeenCalled();
    expect(restoreSystemFilesMock).not.toHaveBeenCalled();
  });

  it("rejects missing or wrong confirmation, unsafe ids and unexpected fields", async () => {
    for (const body of [
      { backupId: "backup-1", confirmation: "restore" },
      { backupId: "backup-1" },
      { backupId: "../evil", confirmation: "RESTORE" },
      { backupId: "..", confirmation: "RESTORE" },
      { backupId: "backup-1", confirmation: "RESTORE", extra: true }
    ]) {
      const response = await POST(request(body));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_RESTORE" } });
    }
    expect(inspectSystemBackupMock).not.toHaveBeenCalled();
  });

  it("rejects switchConnection without restoreDatabase", async () => {
    const response = await POST(
      request({ backupId: "backup-1", confirmation: "RESTORE", restoreWorkspace: true, switchConnection: true })
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_RESTORE" } });
    expect(inspectSystemBackupMock).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing backup and writes nothing", async () => {
    inspectSystemBackupMock.mockRejectedValue(new BackupError("BACKUP_NOT_FOUND", "Backup was not found."));
    const response = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "BACKUP_NOT_FOUND" } });
    expect(verifySystemBackupMock).not.toHaveBeenCalled();
    expect(restoreSystemFilesMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("returns 409 for incompatible migrations or tampered backups before restoring", async () => {
    verifySystemBackupMock.mockRejectedValue(new BackupError("BACKUP_INCOMPATIBLE", "Backup migration is not compatible."));
    const incompatible = await POST(request({ backupId: "backup-1", confirmation: "RESTORE", restoreDatabase: true }));
    expect(incompatible.status).toBe(409);
    expect(await incompatible.json()).toMatchObject({ error: { code: "BACKUP_INCOMPATIBLE" } });

    verifySystemBackupMock.mockRejectedValue(new BackupError("BACKUP_HASH_MISMATCH", "Hash mismatch."));
    const tampered = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(tampered.status).toBe(409);
    expect(await tampered.json()).toMatchObject({ error: { code: "BACKUP_HASH_MISMATCH" } });
    expect(restoreSystemFilesMock).not.toHaveBeenCalled();
    expect(restoreSystemDatabaseMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects restoring workspace when the backup excluded workspace", async () => {
    inspectSystemBackupMock.mockResolvedValue({ ...SUMMARY, includeWorkspace: false });
    const response = await POST(
      request({ backupId: "backup-1", confirmation: "RESTORE", restoreWorkspace: true, restoreDatabase: true })
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_RESTORE" } });
    expect(restoreSystemFilesMock).not.toHaveBeenCalled();
    expect(restoreSystemDatabaseMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("restores memory, workspace and database, audits, and returns pre-restore paths", async () => {
    restoreSystemFilesMock.mockResolvedValue({
      memoryPreRestorePath: "/tmp/memory.pre-restore-1",
      workspacePreRestorePath: "/tmp/workspace.pre-restore-1"
    });
    restoreSystemDatabaseMock.mockResolvedValue({
      databaseName: "fuse_restore",
      switched: true,
      restartRequired: true
    });

    const response = await POST(
      request({
        backupId: "backup-1",
        confirmation: "RESTORE",
        restoreWorkspace: true,
        restoreDatabase: true,
        switchConnection: true
      })
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      backupId: "backup-1",
      restoredMemory: true,
      restoredWorkspace: true,
      restoredDatabase: true,
      switchedDatabase: true,
      restartRequired: true,
      preRestorePaths: {
        memory: "/tmp/memory.pre-restore-1",
        workspace: "/tmp/workspace.pre-restore-1"
      }
    });
    expect(verifySystemBackupMock).toHaveBeenCalledWith("backup-1");
    expect(assertSystemRestoreTargetAvailableMock).toHaveBeenCalledTimes(1);
    expect(restoreSystemFilesMock).toHaveBeenCalledWith("backup-1", { restoreWorkspace: true });
    expect(restoreSystemDatabaseMock).toHaveBeenCalledWith("backup-1", { switchConnection: true });
    expect(rollbackSystemFilesMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).toHaveBeenCalledWith({
      actor: "user",
      action: "settings_backup_restored",
      targetType: "system_backup",
      targetId: "backup-1",
      metadata: {
        restoreWorkspace: true,
        restoreDatabase: true,
        switchedDatabase: true,
        memoryPreRestorePath: "/tmp/memory.pre-restore-1",
        workspacePreRestorePath: "/tmp/workspace.pre-restore-1"
      }
    });
    expect(JSON.stringify(body)).not.toContain("DATABASE_URL");
    expect(JSON.stringify(body)).not.toContain("postgresql://");
  });

  it("restores memory only by default", async () => {
    const response = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      backupId: "backup-1",
      restoredMemory: true,
      restoredWorkspace: false,
      restoredDatabase: false,
      switchedDatabase: false,
      restartRequired: false,
      preRestorePaths: {
        memory: "/tmp/memory.pre-restore-1",
        workspace: null
      }
    });
    expect(restoreSystemFilesMock).toHaveBeenCalledWith("backup-1", { restoreWorkspace: false });
    expect(restoreSystemDatabaseMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          restoreWorkspace: false,
          restoreDatabase: false,
          switchedDatabase: false,
          memoryPreRestorePath: "/tmp/memory.pre-restore-1",
          workspacePreRestorePath: null
        }
      })
    );
  });

  it("rejects an existing restore target before changing files", async () => {
    assertSystemRestoreTargetAvailableMock.mockRejectedValue(
      new BackupError("RESTORE_TARGET_EXISTS", "The restore database already exists.")
    );
    const response = await POST(
      request({ backupId: "backup-1", confirmation: "RESTORE", restoreWorkspace: true, restoreDatabase: true })
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "RESTORE_TARGET_EXISTS" } });
    expect(restoreSystemFilesMock).not.toHaveBeenCalled();
    expect(restoreSystemDatabaseMock).not.toHaveBeenCalled();
    expect(rollbackSystemFilesMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("rolls back restored files when the database step fails after file swap", async () => {
    restoreSystemDatabaseMock.mockRejectedValue(
      new BackupError("RESTORE_TARGET_EXISTS", "The restore database already exists.")
    );
    const response = await POST(
      request({ backupId: "backup-1", confirmation: "RESTORE", restoreWorkspace: true, restoreDatabase: true })
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "RESTORE_TARGET_EXISTS" } });
    expect(rollbackSystemFilesMock).toHaveBeenCalledWith(
      { memoryPreRestorePath: "/tmp/memory.pre-restore-1", workspacePreRestorePath: null },
      { restoreWorkspace: true }
    );
    expect(recordAuditEventMock).toHaveBeenCalledWith({
      actor: "user",
      action: "settings_backup_restore_failed",
      targetType: "system_backup",
      targetId: "backup-1",
      metadata: {
        restoreWorkspace: true,
        restoreDatabase: true,
        errorCode: "RESTORE_TARGET_EXISTS",
        rollbackSucceeded: true,
        memoryPreRestorePath: null,
        workspacePreRestorePath: null
      }
    });
  });

  it("records retained pre-restore paths when rollback after a database failure also fails", async () => {
    restoreSystemDatabaseMock.mockRejectedValue(
      new BackupError("RESTORE_FAILED", "secret database failure")
    );
    rollbackSystemFilesMock.mockRejectedValue(new Error("rollback failed"));
    const response = await POST(
      request({ backupId: "backup-1", confirmation: "RESTORE", restoreWorkspace: true, restoreDatabase: true })
    );
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "RESTORE_FAILED" } });
    expect(JSON.stringify(body)).not.toContain("secret database failure");
    expect(recordAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "settings_backup_restore_failed",
        metadata: expect.objectContaining({
          rollbackSucceeded: false,
          memoryPreRestorePath: "/tmp/memory.pre-restore-1",
          workspacePreRestorePath: null
        })
      })
    );
  });

  it("returns success even when the post-restore audit write fails", async () => {
    recordAuditEventMock.mockRejectedValue(new Error("audit table down"));
    const response = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, backupId: "backup-1" });
  });

  it("maps restore errors to sanitized status codes", async () => {
    restoreSystemDatabaseMock.mockRejectedValue(new BackupError("RESTORE_TARGET_EXISTS", "The restore database already exists."));
    const targetExists = await POST(request({ backupId: "backup-1", confirmation: "RESTORE", restoreDatabase: true }));
    expect(targetExists.status).toBe(409);
    expect(await targetExists.json()).toMatchObject({ error: { code: "RESTORE_TARGET_EXISTS" } });
    expect(rollbackSystemFilesMock).toHaveBeenCalledWith(
      { memoryPreRestorePath: "/tmp/memory.pre-restore-1", workspacePreRestorePath: null },
      { restoreWorkspace: false }
    );
    recordAuditEventMock.mockClear();

    restoreSystemFilesMock.mockRejectedValue(new BackupError("RESTORE_FAILED", "secret restore detail"));
    const failed = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(failed.status).toBe(503);
    const failedBody = await failed.json();
    expect(failedBody).toMatchObject({ error: { code: "RESTORE_FAILED" } });
    expect(JSON.stringify(failedBody)).not.toContain("secret restore detail");

    restoreSystemFilesMock.mockRejectedValue(new Error("postgresql://fuse:supersecret@localhost/fuse exploded"));
    const unexpected = await POST(request({ backupId: "backup-1", confirmation: "RESTORE" }));
    expect(unexpected.status).toBe(503);
    const unexpectedBody = await unexpected.json();
    expect(unexpectedBody).toMatchObject({ error: { code: "RESTORE_FAILED" } });
    expect(JSON.stringify(unexpectedBody)).not.toContain("supersecret");
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });
});
