import { db } from "@fuse/database";

export interface SelectedRequestedSkills {
  selected: string[];
  ignored: string[];
}

export async function selectEnabledSkillSlugs(requested: string[]): Promise<SelectedRequestedSkills> {
  const unique = [...new Set(requested)];
  if (unique.length === 0) return { selected: [], ignored: [] };
  const rows = await db.skill.findMany({
    where: { slug: { in: unique }, enabled: true, source: { in: ["BUILTIN", "IMPORTED"] } },
    select: { slug: true }
  });
  const enabledSlugs = new Set(rows.map((row) => row.slug));
  return {
    selected: unique.filter((slug) => enabledSlugs.has(slug)),
    ignored: unique.filter((slug) => !enabledSlugs.has(slug))
  };
}
