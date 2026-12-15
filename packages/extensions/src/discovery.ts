import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { db } from "@fuse/database";
import { parseSkillFrontmatter, type ParsedSkillFrontmatter } from "./frontmatter";
import { slugify } from "./slug";

export interface SkillRootConfig {
  id: string;
  label: string;
  path: string;
  enabled: boolean;
}

export interface SkillDiagnostic {
  path: string;
  reason: string;
}

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  version: string | null;
  license: string | null;
  source: "BUILTIN" | "IMPORTED" | "EXTERNAL";
  originPath: string | null;
  storagePath: string | null;
  instructions: string;
  allowedTools: string[];
  metadata: Record<string, unknown> | null;
  permissions: Record<string, unknown> | null;
  enabled: boolean;
  contentHash: string;
  bundleHash: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DiscoveryOutcome {
  skills: SkillRecord[];
  diagnostics: SkillDiagnostic[];
}

const MAX_DEPTH = 3;
const MAX_FILES_PER_SCAN = 1000;
const MAX_FILE_BYTES = 1_000_000;

export async function hashSkillFile(file: string): Promise<string> {
  const bytes = await fs.readFile(file);
  return createHash("sha256").update(bytes).digest("hex");
}

export async function listSkillFilesRecursive(dir: string, out: string[], depth = 0): Promise<void> {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES_PER_SCAN) return;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await listSkillFilesRecursive(full, out, depth + 1);
    } else if (entry.isFile()) {
      out.push(path.relative(dir, full));
    }
  }
}

export async function hashSkillBundleForSkillMd(skillMd: string): Promise<string> {
  const dir = path.dirname(skillMd);
  const rels: string[] = [];
  await listSkillFilesRecursive(dir, rels);
  rels.sort();
  const hash = createHash("sha256");
  for (const rel of rels) {
    const abs = path.join(dir, rel);
    hash.update(rel);
    const bytes = await fs.readFile(abs);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

export async function hashSkillBundleForSkillMdEntry(skillMd: string): Promise<string> {
  return hashSkillBundleForSkillMd(skillMd);
}

/** Find every directory (within depth) that directly contains a SKILL.md. */
export async function findSkillDirs(rootPath: string, maxDepth = MAX_DEPTH): Promise<string[]> {
  const dirs: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if ((await fs.readdir(full)).includes("SKILL.md")) {
          dirs.push(full);
          continue;
        }
        await walk(full, depth + 1);
      }
    }
  }
  await walk(path.resolve(rootPath), 0);
  return dirs;
}

async function fileIsReadable(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() && stat.size <= MAX_FILE_BYTES;
  } catch {
    return false;
  }
}

async function resolveInsideRoot(root: string, file: string): Promise<boolean> {
  try {
    const realRoot = await fs.realpath(root);
    const realFile = await fs.realpath(file);
    return realFile.startsWith(realRoot + path.sep) || realFile === realRoot;
  } catch {
    return false;
  }
}

async function skillInstructions(file: string): Promise<string> {
  const content = await fs.readFile(file, "utf8");
  const parsed = parseSkillFrontmatter(content);
  if (!parsed.ok) throw new Error("unparseable SKILL.md");
  return content.slice(content.indexOf("\n---") + 4);
}

export async function discoverSkills(roots: SkillRootConfig[]): Promise<DiscoveryOutcome> {
  const skills: SkillRecord[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  const takenSlugs = new Set<string>((await db.skill.findMany({ select: { slug: true } })).map((s) => s.slug));

  for (const root of roots) {
    if (!root.enabled) continue;
    const skillDirs = await findSkillDirs(root.path);
    for (const dir of skillDirs) {
      const skillMd = path.join(dir, "SKILL.md");
      if (!(await fileIsReadable(skillMd))) {
        diagnostics.push({ path: skillMd, reason: "SKILL.md is missing or larger than 1 MB" });
        continue;
      }
      if (!(await resolveInsideRoot(root.path, skillMd))) {
        diagnostics.push({ path: skillMd, reason: "symlink resolves outside the root" });
        continue;
      }
      let content: string;
      try {
        content = await fs.readFile(skillMd, "utf8");
      } catch {
        diagnostics.push({ path: skillMd, reason: "SKILL.md could not be read" });
        continue;
      }
      const parsed = parseSkillFrontmatter(content);
      if (!parsed.ok) {
        diagnostics.push({ path: skillMd, reason: parsed.reason });
        continue;
      }
      let record: SkillRecord;
      try {
        record = {
          id: `skill_${dir.replace(/[^a-z0-9]/gi, "_")}`,
          slug: "",
          name: parsed.data.name,
          description: parsed.data.description,
          version: parsed.data.version ?? null,
          license: parsed.data.license ?? null,
          source: "EXTERNAL",
          originPath: skillMd,
          storagePath: null,
          instructions: await skillInstructions(skillMd),
          allowedTools: parsed.data.allowedTools ?? [],
          metadata: parsed.data.metadata ?? null,
          permissions: null,
          enabled: false,
          contentHash: await hashSkillFile(skillMd),
          bundleHash: await hashSkillBundleForSkillMd(skillMd),
          createdAt: new Date(),
          updatedAt: new Date()
        };
        record.slug = slugify(record.name, takenSlugs);
        takenSlugs.add(record.slug);
      } catch {
        diagnostics.push({ path: skillMd, reason: "skill body could not be read" });
        continue;
      }
      const existing = await db.skill.findUnique({ where: { originPath: skillMd } });
      if (existing && existing.source === "IMPORTED") {
        // Imported copies are never re-offered as available even if the source reappears.
        continue;
      }
      if (existing) {
        // Re-scan refreshes instructions/content hash but preserves enabled/source.
        const updateData = {
          instructions: record.instructions,
          name: record.name,
          description: record.description,
          version: record.version,
          license: record.license,
          allowedTools: record.allowedTools,
          metadata: record.metadata ?? undefined,
          contentHash: record.contentHash,
          bundleHash: record.bundleHash
        } as never;
        const refreshed = await db.skill.update({ where: { id: existing.id }, data: updateData });
        skills.push(refreshed as unknown as SkillRecord);
      } else {
        const { metadata, permissions, ...rest } = record;
        const createData = {
          ...rest,
          metadata: metadata ?? undefined,
          permissions: permissions ?? undefined
        } as never;
        const created = await db.skill.create({ data: createData });
        skills.push(created as unknown as SkillRecord);
      }
    }
  }
  return { skills, diagnostics };
}
