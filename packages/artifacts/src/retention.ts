import { rm } from "node:fs/promises";
import { db, Prisma } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { resolveArtifactPath } from "./paths";

export interface ExpirableArtifact {
  id: string;
  taskId?: string;
  relativePath?: string;
  expiresAt: Date | null;
  deletedAt: Date | null;
  size: number;
}

export function selectExpiredArtifacts<T extends ExpirableArtifact>(items: T[], now = new Date()): T[] {
  return items.filter((item) => item.expiresAt !== null && item.expiresAt <= now && item.deletedAt === null);
}

export interface PlanArtifactCleanupOptions {
  now?: Date;
  limit?: number;
}

export async function planArtifactCleanup({ now = new Date(), limit = 1_000 }: PlanArtifactCleanupOptions = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new Error("Cleanup limit must be between 1 and 10000.");
  const artifacts = await db.artifact.findMany({
    where: { expiresAt: { lte: now }, deletedAt: null },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true, taskId: true, relativePath: true, size: true, expiresAt: true, deletedAt: true }
  });
  return {
    count: artifacts.length,
    bytes: artifacts.reduce((sum, artifact) => sum + artifact.size, 0),
    items: artifacts.map(({ id, taskId, relativePath, size }) => ({ id, taskId, relativePath, size }))
  };
}

export async function deleteExpiredArtifacts({ confirm, now = new Date(), limit = 1_000 }: PlanArtifactCleanupOptions & { confirm: boolean }) {
  if (confirm !== true) throw new Error("Explicit confirm: true is required for artifact cleanup.");
  const preview = await planArtifactCleanup({ now, limit });
  const workspaceRoot = loadEnv().FUSE_WORKSPACE_DIR;
  const deleted: string[] = [];

  for (const item of preview.items) {
    await db.$transaction(async (tx) => {
      const tasks = await tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`SELECT "status" FROM "Task" WHERE "id" = ${item.taskId} FOR UPDATE`);
      const taskStatus = tasks[0]?.status;
      if (!taskStatus || taskStatus === "PENDING" || taskStatus === "RUNNING") return;
      const current = await tx.artifact.findFirst({
        where: { id: item.id, taskId: item.taskId, expiresAt: { lte: now }, deletedAt: null },
        select: { id: true, taskId: true, relativePath: true, size: true }
      });
      if (!current) return;
      const absolutePath = await resolveArtifactPath(workspaceRoot, current.taskId, current.relativePath);
      await rm(absolutePath, { force: true });
      const changed = await tx.artifact.updateMany({ where: { id: current.id, expiresAt: { lte: now }, deletedAt: null }, data: { deletedAt: now } });
      if (changed.count !== 1) return;

      const task = await tx.task.update({ where: { id: current.taskId }, data: { logSequence: { increment: 1 } }, select: { logSequence: true } });
      await tx.taskLog.create({
        data: {
          taskId: current.taskId,
          sequence: task.logSequence,
          level: "info",
          type: "artifact.cleanup",
          message: `Removed expired artifact ${current.relativePath}.`,
          data: { artifactId: current.id, size: current.size }
        }
      });
      await tx.auditEvent.create({
        data: {
          actor: "system",
          action: "artifact_cleanup",
          targetType: "artifact",
          targetId: current.id,
          metadata: { taskId: current.taskId, relativePath: current.relativePath, size: current.size } satisfies Prisma.InputJsonObject
        }
      });
      deleted.push(current.id);
    });
  }

  return { count: deleted.length, bytes: preview.items.filter((item) => deleted.includes(item.id)).reduce((sum, item) => sum + item.size, 0), deletedIds: deleted };
}
