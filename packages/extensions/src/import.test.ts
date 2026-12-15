import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";

vi.mock("@fuse/database", () => ({
  db: {
    skill: {
      findUnique: vi.fn(),
      update: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { hashSkillFile, hashSkillBundleForSkillMd } from "./discovery";
import { importSkill } from "./import";

async function makeSkillDir(base: string, name: string, extraFiles: Record<string, string> = {}) {
  const dir = path.join(base, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: d\n---\n\nbody\n`);
  for (const [rel, content] of Object.entries(extraFiles)) {
    const file = path.join(dir, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  return dir;
}

async function setupSkill() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "import-src-"));
  const dir = await makeSkillDir(base, "alpha");
  const skillMd = path.join(dir, "SKILL.md");
  const skill = {
    id: "s1",
    slug: "alpha",
    originPath: skillMd,
    contentHash: await hashSkillFile(skillMd),
    bundleHash: await hashSkillBundleForSkillMd(skillMd)
  };
  return { base, skill, skillMd };
}

describe("importSkill", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset();
    vi.mocked(db.skill.update).mockReset();
  });

  it("imports a matching source and marks the skill IMPORTED", async () => {
    const { base, skill } = await setupSkill();
    vi.mocked(db.skill.findUnique).mockResolvedValue(skill as never);
    const memoryRoot = path.join(base, "memory");
    await fs.mkdir(memoryRoot, { recursive: true });
    const result = await importSkill({ skillId: skill.id, bundleHash: skill.bundleHash }, memoryRoot);
    expect(result).toEqual({ ok: true, skillId: skill.id });
    const imported = await fs.stat(path.join(memoryRoot, "skills", "imported", "alpha", "SKILL.md"));
    expect(imported.isFile()).toBe(true);
    expect(db.skill.update).toHaveBeenCalled();
    const arg = vi.mocked(db.skill.update).mock.calls[0]?.[0] as { data: { source: string; storagePath: string } };
    expect(arg.data.source).toBe("IMPORTED");
  });

  it("rejects when the destination exists", async () => {
    const { base, skill } = await setupSkill();
    vi.mocked(db.skill.findUnique).mockResolvedValue(skill as never);
    const memoryRoot = path.join(base, "memory");
    const destDir = path.join(memoryRoot, "skills", "imported", "alpha");
    await fs.mkdir(destDir, { recursive: true });
    const result = await importSkill({ skillId: skill.id, bundleHash: skill.bundleHash }, memoryRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("DESTINATION_EXISTS");
  });

  it("rejects when the source changed after preview", async () => {
    const { base, skill } = await setupSkill();
    vi.mocked(db.skill.findUnique).mockResolvedValue(skill as never);
    const memoryRoot = path.join(base, "memory");
    await fs.mkdir(memoryRoot, { recursive: true });
    await fs.writeFile(path.join(skill.originPath!, "..", "SKILL.md"), "---\nname: alpha\ndescription: d2\n---\n\nchanged\n");
    const result = await importSkill({ skillId: skill.id, bundleHash: skill.bundleHash }, memoryRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("SKILL_CHANGED");
  });

  it("rejects a symlink in the source", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "import-src-"));
    const dir = await makeSkillDir(base, "alpha");
    const outside = path.join(base, "outside");
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "secret.txt"), "x");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
    const skillMd = path.join(dir, "SKILL.md");
    const skill = {
      id: "s1",
      slug: "alpha",
      originPath: skillMd,
      contentHash: await hashSkillFile(skillMd),
      bundleHash: await hashSkillBundleForSkillMd(skillMd)
    };
    vi.mocked(db.skill.findUnique).mockResolvedValue(skill as never);
    const memoryRoot = path.join(base, "memory");
    await fs.mkdir(memoryRoot, { recursive: true });
    const result = await importSkill({ skillId: skill.id, bundleHash: skill.bundleHash }, memoryRoot);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("INVALID_SOURCE");
  });

  it("rejects a source file larger than 1 MB", async () => {
    const { base, skill } = await setupSkill();
    const dir = path.dirname(skill.originPath!);
    await fs.writeFile(path.join(dir, "big.bin"), Buffer.alloc(1_100_000));
    const skillMd = path.join(dir, "SKILL.md");
    const updatedSkill = {
      ...skill,
      contentHash: await hashSkillFile(skillMd),
      bundleHash: await hashSkillBundleForSkillMd(skillMd)
    };
    vi.mocked(db.skill.findUnique).mockResolvedValue(updatedSkill as never);
    const result = await importSkill({ skillId: updatedSkill.id, bundleHash: updatedSkill.bundleHash }, base);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("INVALID_SOURCE");
  });
});
