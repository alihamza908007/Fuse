import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const afterText = new URL(request.url).searchParams.get("after") ?? "0";
  const after = Number(afterText);
  if (!Number.isInteger(after) || after < 0) return Response.json({ error: { code: "INVALID_CURSOR", message: "Log cursor must be a non-negative integer." } }, { status: 422 });
  const task = await db.task.findUnique({ where: { id }, select: { id: true } });
  if (!task) return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });
  const items = await db.taskLog.findMany({ where: { taskId: id, sequence: { gt: after } }, orderBy: { sequence: "asc" }, take: 200 });
  return Response.json({ items, nextAfter: items.at(-1)?.sequence ?? after });
}
