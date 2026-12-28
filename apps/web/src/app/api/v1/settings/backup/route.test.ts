import { beforeEach, describe, expect, it, vi } from "vitest";

const { createSystemBackupMock, recordAuditEventMock } = vi.hoisted(() => ({
  createSystemBackupMock: vi.fn(),
  recordAuditEventMock: vi.fn()
}));

vi.mock("@fuse/database", () => ({
  db: {},
  recordAuditEvent: recordAuditEventMock
}));

vi.mock("@fuse/backup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fuse/backup")>();
  return { ...actual, createSystemBackup: createSystemBackupMock };
});

import { BackupError } from "@fuse/backup";
import { POST } from "./route";

const ORIGIN = "http://127.0.0.1:3210";
const SUMMARY = {
  id: "backup-1",
  createdAt: "2026-12-24T12:00:00.000Z",
  includeWorkspace: false,
  fileCount: 3,
  totalBytes: 1234,
  latestMigration: "20261216120000_extension_foreign_keys",
  migrationCount: 17,
  backupDir: "/tmp/Fuse-Memory/backups/system/backup-1"
};

function request(body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings/backup`, {
    method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

describe("POST /api/v1/settings/backup", () => {
  beforeEach(() => {
    createSystemBackupMock.mockReset();
    recordAuditEventMock.mockReset().mockResolvedValue(undefined);
  });

  it("rejects cross-origin requests without creating a backup or audit", async () => {
    const response = await POST(request({ includeWorkspace: true }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(createSystemBackupMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects invalid strict bodies", async () => {
    const invalidType = await POST(request({ includeWorkspace: "yes" }));
    expect(invalidType.status).toBe(422);
    expect(await invalidType.json()).toMatchObject({ error: { code: "INVALID_BACKUP" } });
    const extraField = await POST(request({ includeWorkspace: true, destination: "/tmp/elsewhere" }));
    expect(extraField.status).toBe(422);
    expect(await extraField.json()).toMatchObject({ error: { code: "INVALID_BACKUP" } });
    expect(createSystemBackupMock).not.toHaveBeenCalled();
  });

  it("creates a memory backup by default, audits it, and returns 201", async () => {
    createSystemBackupMock.mockResolvedValue(SUMMARY);
    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(SUMMARY);
    expect(createSystemBackupMock).toHaveBeenCalledWith({ includeWorkspace: false });
    expect(recordAuditEventMock).toHaveBeenCalledWith({
      actor: "user",
      action: "settings_backup_created",
      targetType: "system_backup",
      targetId: "backup-1",
      metadata: {
        includeWorkspace: false,
        fileCount: 3,
        totalBytes: 1234,
        latestMigration: "20261216120000_extension_foreign_keys"
      }
    });
  });

  it("returns the created backup even when writing the audit event fails", async () => {
    createSystemBackupMock.mockResolvedValue(SUMMARY);
    recordAuditEventMock.mockRejectedValue(new Error("audit table down"));
    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(SUMMARY);
  });

  it("passes includeWorkspace through when requested", async () => {
    createSystemBackupMock.mockResolvedValue({ ...SUMMARY, includeWorkspace: true });
    const response = await POST(request({ includeWorkspace: true }));
    expect(response.status).toBe(201);
    expect(createSystemBackupMock).toHaveBeenCalledWith({ includeWorkspace: true });
    expect(recordAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ includeWorkspace: true }) })
    );
  });

  it("maps unsafe backup paths to 422 without leaking details", async () => {
    createSystemBackupMock.mockRejectedValue(new BackupError("BACKUP_PATH_UNSAFE", "secret-path-detail"));
    const response = await POST(request());
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "INVALID_BACKUP" } });
    expect(JSON.stringify(body)).not.toContain("secret-path-detail");
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("sanitizes unexpected or backup failures to 503 BACKUP_FAILED", async () => {
    createSystemBackupMock.mockRejectedValue(new Error("pg_dump postgresql://fuse:supersecret@localhost/fuse failed"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "BACKUP_FAILED" } });
    expect(JSON.stringify(body)).not.toContain("supersecret");
    expect(JSON.stringify(body)).not.toContain("postgresql://");
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });
});
