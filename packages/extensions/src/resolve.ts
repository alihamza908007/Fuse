import { db } from "@fuse/database";
import { buildSkillContext, scoreSkills, type SkillLike } from "./matching";

export interface ResolvedSkill {
  id: string;
  slug: string;
  name: string;
  matchedBy: "AUTO" | "MANUAL";
}

export interface ResolvedSkillSet {
  selected: ResolvedSkill[];
  context: {
    skills: Array<{ slug: string; name: string; instructions: string }>;
    truncated: boolean;
  };
}

export interface ResolveSkillOptions {
  requestedSkills?: string[];
  minScore?: number;
  autoMatchLimit?: number;
  maxInstructionsChars?: number;
}

/**
 * Resolve the enabled built-in/imported skills that should be loaded for a
 * piece of text. Embedding vectors are optional here: when they are absent the
 * scorer falls back to keyword evidence, matching the worker's degrade path.
 */
export async function resolveSkillsForText(text: string, options: ResolveSkillOptions = {}): Promise<ResolvedSkillSet> {
  const rows = await db.skill.findMany({
    where: { enabled: true, source: { in: ["BUILTIN", "IMPORTED"] } },
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      instructions: true
    },
    orderBy: { slug: "asc" }
  });
  if (rows.length === 0) return { selected: [], context: { skills: [], truncated: false } };

  const candidates: Array<SkillLike & { id: string }> = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    embedding: null
  }));
  const requested = new Set(options.requestedSkills ?? []);
  const scored = scoreSkills(candidates, text, {
    minScore: options.minScore,
    autoMatchLimit: options.autoMatchLimit,
    requestedSkills: options.requestedSkills
  });
  const selected: ResolvedSkill[] = scored.map((entry) => {
    const candidate = candidates.find((item) => item.slug === entry.skill.slug);
    const matchedBy: "AUTO" | "MANUAL" = requested.has(entry.skill.slug) ? "MANUAL" : "AUTO";
    return {
      id: candidate?.id ?? "",
      slug: entry.skill.slug,
      name: entry.skill.name,
      matchedBy
    };
  }).filter((entry) => entry.id.length > 0);

  const block = buildSkillContext(
    scored.map((entry) => entry.skill),
    { maxInstructionsChars: options.maxInstructionsChars }
  );
  return { selected, context: block };
}
