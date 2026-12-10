import { loadEnv } from "@fuse/config";
import { recordAuditEvent } from "@fuse/database";
import { rollbackMemoryDream } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const { id } = await params;
  if (!id || id.length > 100) return Response.json({ error: { code: "INVALID_DREAM_RUN_ID", message: "Dream run id is invalid." } }, { status: 422 });
  try {
    const result = await rollbackMemoryDream(loadEnv().FUSE_MEMORY_DIR, id);
    if (!result.alreadyRolledBack) {
      await recordAuditEvent({ actor: "user", action: "memory_dream_rolled_back", targetType: "dream_run", targetId: id, metadata: result.manifest });
    }
    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not roll back this dream run.";
    const status = /not found/i.test(message) ? 404 : 422;
    return Response.json({ error: { code: "DREAM_ROLLBACK_FAILED", message } }, { status });
  }
}
