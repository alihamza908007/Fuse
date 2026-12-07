import { indexMemoryRoot } from "@fuse/memory";
import { recordAuditEvent } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  try {
    const result = await indexMemoryRoot();
    await recordAuditEvent({ actor: "user", action: "memory_reindexed", targetType: "memory_index", metadata: { indexed: result.indexed, skipped: result.skipped, errors: result.errors.length, dimension: result.dimension, model: result.model } });
    return Response.json(result);
  } catch (error) { return Response.json({ error: { code: "MEMORY_REINDEX_FAILED", message: error instanceof Error ? error.message : "Memory indexing failed." } }, { status: 503 }); }
}
