import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let skills;
  try {
    skills = await db.skill.findMany({
      orderBy: { slug: "asc" },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        version: true,
        license: true,
        source: true,
        originPath: true,
        storagePath: true,
        allowedTools: true,
        metadata: true,
        permissions: true,
        enabled: true,
        contentHash: true,
        bundleHash: true,
        _count: { select: { usages: true } }
      }
    });
  } catch (error) {
    console.error("Skill list failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } }, { status: 503 });
  }
  return Response.json({
    skills: skills.map((skill) => ({
      id: skill.id,
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      version: skill.version,
      license: skill.license,
      source: skill.source,
      originPath: skill.originPath,
      storagePath: skill.storagePath,
      allowedTools: skill.allowedTools,
      metadata: skill.metadata,
      permissions: skill.permissions,
      enabled: skill.enabled,
      contentHash: skill.contentHash,
      bundleHash: skill.bundleHash,
      usageCount: skill._count.usages
    }))
  });
}
