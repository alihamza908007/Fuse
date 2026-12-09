import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "PENDING";
  if (!(["PENDING", "APPROVED", "REJECTED", "EXPIRED"] as string[]).includes(status)) {
    return Response.json({ error: { code: "INVALID_STATUS", message: "Unsupported approval status." } }, { status: 422 });
  }
  const approvals = await db.approval.findMany({
    where: { status: status as "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" },
    orderBy: { createdAt: "desc" },
    include: { task: { select: { id: true, title: true, status: true } } }
  });
  return Response.json({ items: approvals });
}
