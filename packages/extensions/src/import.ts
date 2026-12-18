import * as fs from "node:fs/promises";
import * as path from "node:path";
import { db } from "@fuse/database";
import { hashSkillFile, hashSkillBundleForSkillMd } from "./discovery";

export interface SkillImportRequest {
  skillId: string;
  bundleHash: string;
}

export type SkillImportResult =
  | { ok: true; skillId: string }
  | { ok: false; code: "SKILL_NOT_FOUND" | "SKILL_CHANGED" | "INVALID_SOURCE" | "DESTINATION_EXISTS"; message: string };

const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 1 * 1024 * 1024;

class InvalidSourceError extends Error {}

async function listFilesUnder(dir: string, out: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 8 || out.length > MAX_FILES) return out;
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new InvalidSourceError("symlink in source");
    if (entry.isDirectory()) {
      await listFilesUnder(full, out, depth + 1);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function stageCopy(skillDir: string, tempDir: string): Promise<void> {
  const files = await listFilesUnder(skillDir);
  if (files.length > MAX_FILES) throw new InvalidSourceError("too many files");
  const totalBytes = await Promise.all(files.map(async (file) => {
    const stat = await fs.stat(file);
    if (stat.size > MAX_FILE_BYTES) throw new InvalidSourceError("file larger than 1 MB");
    return stat.size;
  }));
  const total = totalBytes.reduce((sum, size) => sum + size, 0);
  if (total > MAX_TOTAL_BYTES) throw new InvalidSourceError("bundle larger than 10 MB");
  for (const file of files) {
    const rel = path.relative(skillDir, file);
    const dest = path.join(tempDir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(file, dest);
  }
}

export async function importSkill(request: SkillImportRequest, memoryRoot: string): Promise<SkillImportResult> {
  const skill = await db.skill.findUnique({ where: { id: request.skillId } });
  if (!skill) return { ok: false, code: "SKILL_NOT_FOUND", message: "Skill not found." };
  if (!skill.originPath) return { ok: false, code: "SKILL_NOT_FOUND", message: "Skill has no source path." };
  if (skill.source !== "EXTERNAL") {
    return { ok: false, code: "INVALID_SOURCE", message: "Only external skills can be imported." };
  }
  const skillDir = path.dirname(skill.originPath);

  // Pre-check: the source must still match the previewed hashes.
  const sourceContentHash = await hashSkillFile(skill.originPath).catch(() => null);
  if (sourceContentHash === null || sourceContentHash !== skill.contentHash) {
    return { ok: false, code: "SKILL_CHANGED", message: "Skill source changed since inspection." };
  }
  const sourceBundleHash = await hashSkillBundleForSkillMd(skill.originPath).catch(() => null);
  if (sourceBundleHash === null || sourceBundleHash !== request.bundleHash) {
    return { ok: false, code: "SKILL_CHANGED", message: "Skill source changed since inspection." };
  }

  const destination = path.join(memoryRoot, "skills", "imported", skill.slug);
  let tempDir: string | null = null;
  try {
    await fs.mkdir(path.join(memoryRoot, "skills", "imported"), { recursive: true });
    tempDir = await fs.mkdtemp(path.join(memoryRoot, "skills", "imported", ".import-"));
    await stageCopy(skillDir, tempDir);
    // Verify the staged copy, not just the source.
    const stagedContentHash = await hashSkillFile(path.join(tempDir, "SKILL.md")).catch(() => null);
    if (stagedContentHash === null || stagedContentHash !== skill.contentHash) {
      return { ok: false, code: "SKILL_CHANGED", message: "Staged copy does not match the inspected bundle." };
    }
    const stagedBundleHash = await hashSkillBundleForSkillMd(path.join(tempDir, "SKILL.md")).catch(() => null);
    if (stagedBundleHash === null || stagedBundleHash !== request.bundleHash) {
      return { ok: false, code: "SKILL_CHANGED", message: "Staged copy does not match the inspected bundle." };
    }
    if (await fs.stat(destination).then(() => true).catch(() => false)) {
      return { ok: false, code: "DESTINATION_EXISTS", message: "Destination already exists." };
    }
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(tempDir, destination);
    tempDir = null;
    await db.skill.update({
      where: { id: skill.id },
      data: {
        source: "IMPORTED",
        storagePath: path.relative(memoryRoot, destination),
        importedAt: new Date()
      } as never
    });
    return { ok: true, skillId: skill.id };
  } catch (error) {
    if (error instanceof InvalidSourceError) {
      return { ok: false, code: "INVALID_SOURCE", message: error.message };
    }
    throw error;
  } finally {
    if (tempDir !== null) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
