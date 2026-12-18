import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "@fuse/database";
import { parseSkillFrontmatter } from "./frontmatter";
import { slugify } from "./slug";
import { findSkillDirs, hashSkillBundleForSkillMd, hashSkillFile } from "./discovery";

export const BUILTIN_SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "builtin");

export async function seedBuiltinSkills(root: string = BUILTIN_SKILLS_DIR): Promise<void> {
  const dirs = (await findSkillDirs(root)).sort();
  if (dirs.length === 0) return;
  const takenSlugs = new Set<string>((await db.skill.findMany({ select: { slug: true } })).map((skill) => skill.slug));

  for (const dir of dirs) {
    const skillMd = path.join(dir, "SKILL.md");
    let content: string;
    try {
      content = await fs.readFile(skillMd, "utf8");
    } catch {
      continue;
    }
    const parsed = parseSkillFrontmatter(content);
    if (!parsed.ok) continue;
    const contentHash = await hashSkillFile(skillMd);
    const bundleHash = await hashSkillBundleForSkillMd(skillMd);
    const existing = await db.skill.findUnique({ where: { originPath: skillMd } });
    if (existing) {
      takenSlugs.add(existing.slug);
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
          source: "BUILTIN",
          contentHash,
          bundleHash
        } as never
      });
      continue;
    }
    const slug = slugify(parsed.data.name, takenSlugs);
    takenSlugs.add(slug);
    await db.skill.create({
      data: {
        id: `builtin_${slug}`,
        slug,
        name: parsed.data.name,
        description: parsed.data.description,
        version: parsed.data.version ?? null,
        license: parsed.data.license ?? null,
        source: "BUILTIN",
        originPath: skillMd,
        storagePath: null,
        instructions: parsed.body,
        allowedTools: parsed.data.allowedTools ?? [],
        metadata: parsed.data.metadata ?? undefined,
        permissions: undefined,
        enabled: false,
        contentHash,
        bundleHash
      } as never
    });
  }
}
