import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { db } from "@fuse/database";
import { parseSkillFrontmatter } from "./frontmatter";
import { resolveSkillRootPath } from "./settings";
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

export interface DiscoverSkillsOptions {
  memoryRoot?: string;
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
  let visitedEntries = 0;
  const root = resolveSkillRootPath(rootPath);
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || visitedEntries >= MAX_FILES_PER_SCAN) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    if (entries.some((entry) => entry.name === "SKILL.md")) {
      dirs.push(dir);
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (visitedEntries >= MAX_FILES_PER_SCAN) return;
      visitedEntries += 1;
      const full = path.join(dir, entry.name);
      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        await walk(full, depth + 1);
      }
    }
  }
  await walk(root, 0);
  dirs.sort();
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

async function isInsideRoot(root: string, file: string): Promise<boolean> {
  try {
    const realRoot = await fs.realpath(root);
    const realFile = await fs.realpath(file);
    return realFile.startsWith(realRoot + path.sep) || realFile === realRoot;
  } catch {
    return false;
  }
}

interface ParsedSkillBundle {
  name: string;
  description: string;
  version: string | null;
  license: string | null;
  instructions: string;
  allowedTools: string[];
  metadata: Record<string, unknown> | null;
  contentHash: string;
  bundleHash: string;
}

type BundleResult = { ok: true; bundle: ParsedSkillBundle } | { ok: false; reason: string };

async function readSkillBundle(skillMd: string): Promise<BundleResult> {
  if (!(await fileIsReadable(skillMd))) {
    return { ok: false, reason: "SKILL.md is missing or larger than 1 MB" };
  }
  let content: string;
  try {
    content = await fs.readFile(skillMd, "utf8");
  } catch {
    return { ok: false, reason: "SKILL.md could not be read" };
  }
  const parsed = parseSkillFrontmatter(content);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason };
  }
  try {
    return {
      ok: true,
      bundle: {
        name: parsed.data.name,
        description: parsed.data.description,
        version: parsed.data.version ?? null,
        license: parsed.data.license ?? null,
        instructions: parsed.body,
        allowedTools: parsed.data.allowedTools ?? [],
        metadata: parsed.data.metadata ?? null,
        contentHash: await hashSkillFile(skillMd),
        bundleHash: await hashSkillBundleForSkillMd(skillMd)
      }
    };
  } catch {
    return { ok: false, reason: "skill body could not be read" };
  }
}

export async function discoverSkills(roots: SkillRootConfig[], options: DiscoverSkillsOptions = {}): Promise<DiscoveryOutcome> {
  const skills: SkillRecord[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  const takenSlugs = new Set<string>((await db.skill.findMany({ select: { slug: true } })).map((skill) => skill.slug));

  for (const root of roots) {
    if (!root.enabled) continue;
    const rootPath = resolveSkillRootPath(root.path);
    const skillDirs = await findSkillDirs(rootPath);
    for (const dir of skillDirs) {
      const skillMd = path.join(dir, "SKILL.md");
      if (!(await fileIsReadable(skillMd))) {
        diagnostics.push({ path: skillMd, reason: "SKILL.md is missing or larger than 1 MB" });
        continue;
      }
      if (!(await isInsideRoot(rootPath, skillMd))) {
        diagnostics.push({ path: skillMd, reason: "symlink resolves outside the root" });
        continue;
      }
      const result = await readSkillBundle(skillMd);
      if (!result.ok) {
        diagnostics.push({ path: skillMd, reason: result.reason });
        continue;
      }
      const existing = await db.skill.findUnique({ where: { originPath: skillMd } });
      if (existing && existing.source === "IMPORTED") {
        // Imported copies are never re-offered as available even if the source reappears.
        continue;
      }
      if (existing) {
        takenSlugs.add(existing.slug);
        const updated = await db.skill.update({
          where: { id: existing.id },
          data: {
            instructions: result.bundle.instructions,
            name: result.bundle.name,
            description: result.bundle.description,
            version: result.bundle.version,
            license: result.bundle.license,
            allowedTools: result.bundle.allowedTools,
            metadata: result.bundle.metadata ?? undefined,
            contentHash: result.bundle.contentHash,
            bundleHash: result.bundle.bundleHash
          } as never
        });
        skills.push(updated as unknown as SkillRecord);
        continue;
      }
      const slug = slugify(result.bundle.name, takenSlugs);
      takenSlugs.add(slug);
      const created = await db.skill.create({
        data: {
          id: `skill_${slug}`,
          slug,
          name: result.bundle.name,
          description: result.bundle.description,
          version: result.bundle.version,
          license: result.bundle.license,
          source: "EXTERNAL",
          originPath: skillMd,
          storagePath: null,
          instructions: result.bundle.instructions,
          allowedTools: result.bundle.allowedTools,
          metadata: result.bundle.metadata ?? undefined,
          permissions: undefined,
          enabled: false,
          contentHash: result.bundle.contentHash,
          bundleHash: result.bundle.bundleHash
        } as never
      });
      skills.push(created as unknown as SkillRecord);
    }
  }

  if (options.memoryRoot) {
    const memoryRoot = path.resolve(options.memoryRoot);
    const importedRoot = path.join(memoryRoot, "skills", "imported");
    const importedDirs = await findSkillDirs(importedRoot);
    for (const dir of importedDirs) {
      const skillMd = path.join(dir, "SKILL.md");
      if (!(await fileIsReadable(skillMd))) {
        diagnostics.push({ path: skillMd, reason: "SKILL.md is missing or larger than 1 MB" });
        continue;
      }
      if (!(await isInsideRoot(memoryRoot, skillMd))) {
        diagnostics.push({ path: skillMd, reason: "symlink resolves outside the memory root" });
        continue;
      }
      const result = await readSkillBundle(skillMd);
      if (!result.ok) {
        diagnostics.push({ path: skillMd, reason: result.reason });
        continue;
      }
      const storagePath = path.relative(memoryRoot, dir);
      const existing = await db.skill.findUnique({ where: { storagePath } });
      if (existing) {
        takenSlugs.add(existing.slug);
        const refreshed = await db.skill.update({
          where: { id: existing.id },
          data: {
            instructions: result.bundle.instructions,
            name: result.bundle.name,
            description: result.bundle.description,
            version: result.bundle.version,
            license: result.bundle.license,
            allowedTools: result.bundle.allowedTools,
            metadata: result.bundle.metadata ?? undefined,
            contentHash: result.bundle.contentHash,
            bundleHash: result.bundle.bundleHash,
            source: "IMPORTED"
          } as never
        });
        skills.push(refreshed as unknown as SkillRecord);
        continue;
      }
      const slug = slugify(result.bundle.name, takenSlugs);
      takenSlugs.add(slug);
      const created = await db.skill.create({
        data: {
          id: `skill_${slug}`,
          slug,
          name: result.bundle.name,
          description: result.bundle.description,
          version: result.bundle.version,
          license: result.bundle.license,
          source: "IMPORTED",
          originPath: null,
          storagePath,
          instructions: result.bundle.instructions,
          allowedTools: result.bundle.allowedTools,
          metadata: result.bundle.metadata ?? undefined,
          permissions: undefined,
          enabled: false,
          contentHash: result.bundle.contentHash,
          bundleHash: result.bundle.bundleHash
        } as never
      });
      skills.push(created as unknown as SkillRecord);
    }
  }

  return { skills, diagnostics };
}
