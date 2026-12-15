import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "@fuse/database";
import { parseSkillFrontmatter } from "./frontmatter";
import { slugify } from "./slug";
import { findSkillDirs, hashSkillBundleForSkillMd, hashSkillFile } from "./discovery";

export const BUILTIN_SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "builtin");

export async function seedBuiltinSkills(root: string = BUILTIN_SKILLS_DIR): Promise<void> {
  let dirs: string[];
  try {
    dirs = await findSkillDirs(root);
  } catch {
    return;
  }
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
    const originPath = skillMd;
    const existing = await db.skill.findUnique({ where: { originPath } });
    if (existing) {
      // Re-seeding updates instructions/content hash but preserves enabled.
      await db.skill.update({
        where: { id: existing.id },
        data: {
          instructions: content.slice(content.indexOf("\n---") + 4),
          name: parsed.data.name,
          description: parsed.data.description,
          version: parsed.data.version ?? existing.version,
          license: parsed.data.license ?? existing.license,
          contentHash: await hashSkillFile(skillMd),
          bundleHash: await hashSkillBundleForSkillMd(skillMd)
        } as never
      });
      continue;
    }
    await db.skill.create({
      data: {
        id: `skill_${dir.replace(/[^a-z0-9]/gi, "_")}`,
        slug: slugify(parsed.data.name, new Set()),
        name: parsed.data.name,
        description: parsed.data.description,
        version: parsed.data.version ?? null,
        license: parsed.data.license ?? null,
        source: "BUILTIN",
        originPath,
        storagePath: null,
        instructions: content.slice(content.indexOf("\n---") + 4),
        allowedTools: parsed.data.allowedTools ?? [],
        metadata: parsed.data.metadata ?? null,
        permissions: null,
        enabled: false,
        contentHash: await hashSkillFile(skillMd),
        bundleHash: await hashSkillBundleForSkillMd(skillMd),
        createdAt: new Date(),
        updatedAt: new Date()
      } as never
    });
  }
}
