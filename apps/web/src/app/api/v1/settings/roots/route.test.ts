import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const { listApprovedRootsMock, upsertApprovedRootMock, recordAuditEventMock } = vi.hoisted(() => ({
  listApprovedRootsMock: vi.fn(),
  upsertApprovedRootMock: vi.fn(),
  recordAuditEventMock: vi.fn()
}));

vi.mock("@fuse/database", () => ({
  db: {},
  listApprovedRoots: listApprovedRootsMock,
  upsertApprovedRoot: upsertApprovedRootMock,
  recordAuditEvent: recordAuditEventMock
}));

import { GET, POST } from "./route";

const ORIGIN = "http://127.0.0.1:3210";
const created: string[] = [];

function post(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/settings/roots`, {
    method: "POST",
    headers: { host: "127.0.0.1:3210", origin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-route-root-"));
  created.push(dir);
  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("GET /api/v1/settings/roots", () => {
  beforeEach(() => {
    listApprovedRootsMock.mockReset();
  });

  it("returns database metadata rows sorted by label without existence fields", async () => {
    listApprovedRootsMock.mockResolvedValue([
      {
        id: "root-b",
        path: "/b",
        label: "Beta",
        mode: "READ_WRITE",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T10:00:00.000Z")
      },
      {
        id: "root-a",
        path: "/a",
        label: "Alpha",
        mode: "READ_ONLY",
        createdAt: new Date("2026-12-20T00:00:00.000Z"),
        updatedAt: new Date("2026-12-21T09:00:00.000Z")
      }
    ]);

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual([
      { id: "root-a", path: "/a", label: "Alpha", mode: "READ_ONLY", updatedAt: "2026-12-21T09:00:00.000Z" },
      { id: "root-b", path: "/b", label: "Beta", mode: "READ_WRITE", updatedAt: "2026-12-21T10:00:00.000Z" }
    ]);
    expect(body.every((root: Record<string, unknown>) => !("exists" in root))).toBe(true);
  });
});

describe("POST /api/v1/settings/roots", () => {
  beforeEach(() => {
    listApprovedRootsMock.mockReset().mockResolvedValue([]);
    upsertApprovedRootMock.mockReset();
    recordAuditEventMock.mockReset();
  });

  it("rejects cross-origin requests without writing or auditing", async () => {
    const dir = await tempDir();
    const response = await POST(post({ path: dir, label: "Docs", mode: "READ_ONLY" }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(upsertApprovedRootMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("rejects invalid bodies and invalid root paths", async () => {
    const invalidBody = await POST(post({ path: "/tmp/x", label: "", mode: "READ_ONLY" }));
    expect(invalidBody.status).toBe(422);
    expect(await invalidBody.json()).toMatchObject({ error: { code: "INVALID_ROOT" } });

    const relative = await POST(post({ path: "relative", label: "Docs", mode: "READ_ONLY" }));
    expect(relative.status).toBe(422);
    expect(await relative.json()).toMatchObject({ error: { code: "INVALID_ROOT_PATH" } });
    expect(upsertApprovedRootMock).not.toHaveBeenCalled();
  });

  it("creates a canonical approved root, audits it, and returns 201", async () => {
    const dir = await tempDir();
    const canonical = await fs.realpath(dir);
    const updatedAt = new Date("2026-12-24T10:00:00.000Z");
    upsertApprovedRootMock.mockResolvedValue({
      id: "root-1",
      path: canonical,
      label: "Docs",
      mode: "READ_ONLY",
      createdAt: updatedAt,
      updatedAt
    });

    const response = await POST(post({ path: dir, label: " Docs ", mode: "READ_ONLY" }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: "root-1",
      path: canonical,
      label: "Docs",
      mode: "READ_ONLY",
      updatedAt: updatedAt.toISOString()
    });
    expect(upsertApprovedRootMock).toHaveBeenCalledWith({ path: canonical, label: "Docs", mode: "READ_ONLY" });
    expect(recordAuditEventMock).toHaveBeenCalledWith({
      actor: "user",
      action: "approved_root_created",
      targetType: "approved_root",
      targetId: "root-1",
      metadata: { path: canonical, label: "Docs", mode: "READ_ONLY" }
    });
  });

  it("rejects a duplicate canonical path with 409", async () => {
    const dir = await tempDir();
    const canonical = await fs.realpath(dir);
    listApprovedRootsMock.mockResolvedValue([
      { id: "root-1", path: canonical, label: "Docs", mode: "READ_ONLY", createdAt: new Date(), updatedAt: new Date() }
    ]);

    const response = await POST(post({ path: dir, label: "Docs again", mode: "READ_WRITE" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "ROOT_EXISTS" } });
    expect(upsertApprovedRootMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("returns 503 when saving fails", async () => {
    const dir = await tempDir();
    upsertApprovedRootMock.mockRejectedValue(new Error("database down"));
    const response = await POST(post({ path: dir, label: "Docs", mode: "READ_ONLY" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "ROOT_SAVE_FAILED" } });
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });
});
