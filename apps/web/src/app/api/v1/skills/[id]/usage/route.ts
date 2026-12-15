import { SkillUsageSchema } from "@fuse/contracts";
import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const usages = await db.skillUsage.findMany({ where: { skillId: id }, orderBy: { createdAt: "desc" }, take: 50 });
  return Response.json({ usages: usages.map((usage) => SkillUsageSchema.parse(usage)) });
}
