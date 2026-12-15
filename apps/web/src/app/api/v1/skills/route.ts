import { SkillSchema } from "@fuse/contracts";
import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const skills = await db.skill.findMany({
    orderBy: { slug: "asc" },
    include: { usages: { orderBy: { createdAt: "desc" }, take: 5 } }
  });
  return Response.json({ skills: skills.map((skill) => SkillSchema.parse(skill)) });
}
