import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const task = await db.task.findUnique({ where: { id }, select: { id: true } });
  if (!task) return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });
  const steps = await db.taskStep.findMany({ where: { taskId: id }, orderBy: { ordinal: "asc" } });
  return Response.json({ items: steps });
}
