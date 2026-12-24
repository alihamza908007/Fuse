import { beforeEach, describe, expect, it, vi } from "vitest";

const { listSystemBackupsMock } = vi.hoisted(() => ({ listSystemBackupsMock: vi.fn() }));

vi.mock("@fuse/database", () => ({
  db: {},
  recordAuditEvent: vi.fn()
}));

vi.mock("@fuse/backup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fuse/backup")>();
  return { ...actual, listSystemBackups: listSystemBackupsMock };
});

import { GET } from "./route";

describe("GET /api/v1/settings/backups", () => {
  beforeEach(() => {
    listSystemBackupsMock.mockReset();
  });

  it("returns system backup summaries", async () => {
    const summaries = [
      {
        id: "backup-b",
        createdAt: "2026-12-24T12:00:00.000Z",
        includeWorkspace: true,
        fileCount: 4,
        totalBytes: 2048,
        latestMigration: "20261216120000_extension_foreign_keys",
        migrationCount: 17,
        backupDir: "/tmp/Fuse-Memory/backups/system/backup-b"
      }
    ];
    listSystemBackupsMock.mockResolvedValue(summaries);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summaries);
  });

  it("returns 503 when backups cannot be listed", async () => {
    listSystemBackupsMock.mockRejectedValue(new Error("disk unreadable at postgresql://secret"));
    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "BACKUP_UNAVAILABLE" } });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
