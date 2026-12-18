import * as fs from "node:fs/promises";
import * as path from "node:path";
import { db } from "@fuse/database";
import { resolveInsideRoot } from "@fuse/config";
import { parseSkillFrontmatter } from "./frontmatter";
import { hashSkillFile, hashSkillBundleForSkillMd } from "./discovery";
import { buildSkillContext, scoreSkills, type SkillLike } from "./matching";
import { defaultSkillSettings, getSkillSettings } from "./settings";

export interface ResolvedSkill {
  id: string;
  slug: string;
  name: string;
  matchedBy: "AUTO" | "MANUAL";
}

export interface ResolvedSkillSet {
  selected: ResolvedSkill[];
  ignoredRequestedSkills?: string[];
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
  memoryRoot?: string;
}

async function refreshImportedSkills(memoryRoot: string): Promise<void> {
  const rows = await db.skill.findMany({
    where: { enabled: true, source: "IMPORTED", storagePath: { not: null } },
    orderBy: { slug: "asc" },
    select: { id: true, storagePath: true }
  });
  for (const row of rows.slice(0, 20)) {
    if (!row.storagePath) continue;
    try {
      const skillDir = path.resolve(await resolveInsideRoot(memoryRoot, row.storagePath));
      const skillMd = path.join(skillDir, "SKILL.md");
      const content = await fs.readFile(skillMd, "utf8");
      const parsed = parseSkillFrontmatter(content);
      if (!parsed.ok) continue;
      const contentHash = await hashSkillFile(skillMd);
      const bundleHash = await hashSkillBundleForSkillMd(skillMd);
      const existing = await db.skill.findUnique({ where: { storagePath: row.storagePath } });
      if (!existing || existing.source !== "IMPORTED") continue;
      if (existing.contentHash === contentHash && existing.bundleHash === bundleHash) continue;
      await db.skill.update({
        where: { id: existing.id },
        data: {
          instructions: parsed.body,
          name: parsed.data.name,
          description: parsed.data.description,
          version: parsed.data.version ?? null,
          license: parsed.data.license ?? null,
          allowedTools: parsed.data.allowedTools ?? [],
          metadata: parsed.data.metadata ?? undefined,
          contentHash,
          bundleHash
        } as never
      });
    } catch {
      // Hand-edited imported skill files are skipped; stale DB rows remain usable.
    }
  }
}

export async function resolveSkillsForText(text: string, options: ResolveSkillOptions = {}): Promise<ResolvedSkillSet> {
  const settings = await getSkillSettings().catch(() => defaultSkillSettings());
  if (options.memoryRoot) {
    await refreshImportedSkills(options.memoryRoot).catch(() => undefined);
  }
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
  if (rows.length === 0) {
    return {
      selected: [],
      ignoredRequestedSkills: (options.requestedSkills ?? []).filter((slug) => !rows.some((row) => row.slug === slug)),
      context: { skills: [], truncated: false }
    };
  }

  const candidates: Array<SkillLike & { id: string }> = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    embedding: null
  }));
  const minScore = options.minScore ?? settings.minScore;
  const autoMatchLimit = options.autoMatchLimit ?? settings.autoMatchLimit;
  const requested = new Set(options.requestedSkills ?? []);
  const scored = scoreSkills(candidates, text, {
    minScore,
    autoMatchLimit,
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
  const ignoredRequestedSkills = (options.requestedSkills ?? []).filter((slug) => !selected.some((entry) => entry.slug === slug));

  const contextBudget = Number(process.env.FUSE_CONTEXT_TOKEN_BUDGET ?? 8_000);
  const tokenBudget = Math.min(2000, Math.floor(contextBudget * 0.25));
  const block = buildSkillContext(
    scored.map((entry) => entry.skill),
    {
      maxInstructionsChars: options.maxInstructionsChars ?? settings.maxInstructionsChars,
      tokenBudget
    }
  );
  return { selected, ignoredRequestedSkills, context: block };
}
