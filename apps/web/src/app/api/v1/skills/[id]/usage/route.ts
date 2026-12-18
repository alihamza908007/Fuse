import { SkillUsageSchema } from "@fuse/contracts";
import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const skill = await db.skill.findUnique({ where: { id }, select: { id: true } });
    if (!skill) {
      return Response.json({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } }, { status: 404 });
    }
    const usages = await db.skillUsage.findMany({ where: { skillId: id }, orderBy: { createdAt: "desc" }, take: 50 });
    return Response.json({ usages: usages.map((usage) => SkillUsageSchema.parse(usage)) });
  } catch (error) {
    console.error("Skill usage load failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } }, { status: 503 });
  }
}
