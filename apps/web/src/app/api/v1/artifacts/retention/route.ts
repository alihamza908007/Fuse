import { z } from "zod";
import { deleteExpiredArtifacts, planArtifactCleanup } from "@fuse/artifacts";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await planArtifactCleanup());
  } catch {
    return Response.json({ error: { code: "RETENTION_PREVIEW_FAILED", message: "Could not prepare artifact cleanup preview." } }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const body = z.object({ confirm: z.literal(true) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: { code: "CONFIRMATION_REQUIRED", message: "Send { confirm: true } to delete expired artifacts." } }, { status: 422 });
  try {
    return Response.json(await deleteExpiredArtifacts({ confirm: true }));
  } catch (error) {
    return Response.json({ error: { code: "RETENTION_CLEANUP_FAILED", message: error instanceof Error ? error.message : "Could not delete expired artifacts." } }, { status: 503 });
  }
}
