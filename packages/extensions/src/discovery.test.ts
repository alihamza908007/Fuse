import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("@fuse/database", () => ({
  db: {
    skill: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(({ data }: { data: unknown }) => data)
    },
    appSetting: { findUnique: vi.fn().mockResolvedValue(null) }
  }
}));

import { db } from "@fuse/database";
import { discoverSkills } from "./discovery";

async function makeSkillDir(base: string, name: string, extra?: Record<string, string>) {
  const dir = path.join(base, name);
  await fs.mkdir(dir, { recursive: true });
  const frontmatter = `---\nname: ${name}\ndescription: "d ${name}"\n${extra ? Object.entries(extra).map(([k, v]) => `${k}: ${v}`).join("\n") + "\n" : ""}---\n\nbody\n`;
  await fs.writeFile(path.join(dir, "SKILL.md"), frontmatter);
  return dir;
}

describe("discoverSkills", () => {
  beforeEach(async () => {
    vi.mocked(db.skill.findUnique).mockReset().mockResolvedValue(null);
    vi.mocked(db.skill.findMany).mockReset().mockResolvedValue([]);
  });

  it("discovers a valid skill from an enabled root", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "skills-"));
    await makeSkillDir(base, "alpha");
    const roots = [{ id: "r", label: "r", path: base, enabled: true }];
    const { skills, diagnostics } = await discoverSkills(roots);
    expect(diagnostics).toEqual([]);
    expect(skills).toHaveLength(1);
    expect((skills[0] as { slug: string }).slug).toBe("alpha");
  });

  it("reports malformed SKILL.md as a diagnostic", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "skills-"));
    const dir = path.join(base, "bad");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), "no frontmatter");
    const roots = [{ id: "r", label: "r", path: base, enabled: true }];
    const { skills, diagnostics } = await discoverSkills(roots);
    expect(skills).toHaveLength(0);
    expect(diagnostics).toHaveLength(1);
  });

  it("skips disabled roots", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "skills-"));
    await makeSkillDir(base, "alpha");
    const roots = [{ id: "r", label: "r", path: base, enabled: false }];
    const { skills } = await discoverSkills(roots);
    expect(skills).toHaveLength(0);
  });

  it("reports symlink escape as a diagnostic", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "skills-"));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "outside-"));
    await fs.writeFile(path.join(outside, "SKILL.md"), "---\nname: x\ndescription: d\n---\n");
    const dir = path.join(base, "linked");
    await fs.mkdir(dir, { recursive: true });
    await fs.symlink(path.join(outside, "SKILL.md"), path.join(dir, "SKILL.md"));
    const roots = [{ id: "r", label: "r", path: base, enabled: true }];
    const { skills, diagnostics } = await discoverSkills(roots);
    expect(skills).toHaveLength(0);
    expect(diagnostics).toHaveLength(1);
  });

  it("skips skills whose origin path is already imported", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "skills-"));
    await makeSkillDir(base, "alpha");
    const origin = path.join(base, "alpha", "SKILL.md");
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", source: "IMPORTED" } as never);
    const roots = [{ id: "r", label: "r", path: base, enabled: true }];
    const { skills } = await discoverSkills(roots);
    expect(skills).toHaveLength(0);
    expect(origin).toBeTruthy();
  });
});
