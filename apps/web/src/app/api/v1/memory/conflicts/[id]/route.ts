import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = z.object({ resolution: z.string().trim().min(1).max(5_000) }).safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_RESOLUTION", message: "Add a short resolution note." } }, { status: 422 });
  const { id } = await params;
  try {
    const conflict = await db.memoryConflict.update({ where: { id }, data: { status: "RESOLVED", resolution: input.data.resolution, resolvedAt: new Date() } });
    await recordAuditEvent({ actor: "user", action: "memory_conflict_resolved", targetType: "memory_conflict", targetId: id });
    return Response.json(conflict);
  } catch { return Response.json({ error: { code: "CONFLICT_NOT_FOUND", message: "Open memory conflict was not found." } }, { status: 404 }); }
}
