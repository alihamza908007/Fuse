import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checkpoints = await db.taskCheckpoint.findMany({ where: { taskId: id }, orderBy: { sequence: "desc" }, take: 50 });
  return Response.json({ checkpoints });
}
