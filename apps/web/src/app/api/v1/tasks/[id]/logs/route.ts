import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(request.url);
  const after = Number(url.searchParams.get("after") ?? "0");
  const logs = await db.taskLog.findMany({
    where: { taskId: id, ...(Number.isFinite(after) && after > 0 ? { sequence: { gt: after } } : {}) },
    orderBy: { sequence: "asc" },
    take: 500
  });
  return Response.json({ logs });
}
