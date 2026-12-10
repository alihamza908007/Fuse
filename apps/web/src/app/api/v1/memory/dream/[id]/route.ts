import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!id || id.length > 100) return Response.json({ error: { code: "INVALID_DREAM_RUN_ID", message: "Dream run id is invalid." } }, { status: 422 });
  const run = await db.dreamRun.findUnique({
    where: { id },
    include: {
      proposals: { orderBy: { createdAt: "asc" } },
      conflicts: { orderBy: { createdAt: "asc" } },
      versions: { include: { document: { select: { relativePath: true } } }, orderBy: { createdAt: "asc" } }
    }
  });
  if (!run) return Response.json({ error: { code: "DREAM_RUN_NOT_FOUND", message: "Dream run was not found." } }, { status: 404 });
  return Response.json({
    run: {
      id: run.id,
      status: run.status,
      trigger: run.trigger,
      windowStart: run.windowStart,
      windowEnd: run.windowEnd,
      summary: run.summary,
      statistics: run.statistics,
      error: run.error,
      rollbackManifest: run.rollbackManifest,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      proposals: run.proposals,
      conflicts: run.conflicts,
      versions: run.versions.map((version) => ({ ...version, relativePath: version.document.relativePath, document: undefined }))
    }
  });
}
