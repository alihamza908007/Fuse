import { unlink } from "node:fs/promises";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { resolveArtifactPath } from "./paths";
import type { RetentionItem, RetentionPreview } from "@fuse/contracts";

export interface ExpirableArtifact {
  id: string;
  taskId: string;
  relativePath: string;
  size: number;
  expiresAt: Date | null;
  deletedAt: Date | null;
}

export function selectExpiredArtifacts(items: ExpirableArtifact[], now: Date): ExpirableArtifact[] {
  return items.filter((item) => item.deletedAt === null && item.expiresAt !== null && item.expiresAt.getTime() < now.getTime());
}

export async function planArtifactCleanup(options: { now?: Date; limit?: number } = {}): Promise<RetentionPreview> {
  const now = options.now ?? new Date();
  const rows = await db.artifact.findMany({
    where: { expiresAt: { lt: now }, deletedAt: null },
    orderBy: { expiresAt: "asc" },
    take: options.limit ?? 200,
    select: { id: true, taskId: true, relativePath: true, size: true, expiresAt: true }
  });
  const items: RetentionItem[] = rows.map((row) => ({
    id: row.id,
    taskId: row.taskId,
    relativePath: row.relativePath,
    size: row.size,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null
  }));
  return { count: items.length, bytes: items.reduce((total, item) => total + item.size, 0), items };
}

export async function deleteExpiredArtifacts(options: { confirm: boolean; now?: Date; limit?: number }): Promise<{ deleted: number; bytes: number }> {
  if (options.confirm !== true) throw new Error("Artifact cleanup requires explicit confirmation.");
  const now = options.now ?? new Date();
  const workspaceRoot = loadEnv().FUSE_WORKSPACE_DIR;
  const rows = await db.artifact.findMany({
    where: { expiresAt: { lt: now }, deletedAt: null },
    orderBy: { expiresAt: "asc" },
    take: options.limit ?? 200
  });
  let deleted = 0;
  let bytes = 0;
  for (const row of rows) {
    const absolutePath = await resolveArtifactPath(workspaceRoot, row.taskId, row.relativePath);
    await unlink(absolutePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await db.artifact.update({ where: { id: row.id }, data: { deletedAt: new Date() } });
    await db.auditEvent.create({
      data: {
        actor: "system",
        action: "artifact_cleanup",
        targetType: "artifact",
        targetId: row.id,
        metadata: { taskId: row.taskId, relativePath: row.relativePath, bytes: row.size }
      }
    });
    deleted += 1;
    bytes += row.size;
  }
  return { deleted, bytes };
}
