import { db } from "@fuse/database";
import { ApprovalStatusSchema } from "@fuse/contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = ApprovalStatusSchema.safeParse(url.searchParams.get("status") ?? "PENDING");
  if (!parsed.success) {
    return Response.json({ error: { code: "INVALID_STATUS", message: "Unknown approval status." } }, { status: 422 });
  }
  const approvals = await db.approval.findMany({
    where: { status: parsed.data },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { task: { select: { id: true, title: true, instruction: true, status: true } } }
  });
  return Response.json({ approvals });
}
