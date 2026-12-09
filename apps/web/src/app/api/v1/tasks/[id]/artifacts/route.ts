import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const artifacts = await db.artifact.findMany({ where: { taskId: id, deletedAt: null }, orderBy: { createdAt: "asc" } });
  return Response.json({ artifacts });
}
