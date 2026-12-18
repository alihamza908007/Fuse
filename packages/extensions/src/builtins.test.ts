import { beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("@fuse/database", () => ({
  db: {
    skill: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(({ data }: { data: unknown }) => data),
      update: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { BUILTIN_SKILLS_DIR, seedBuiltinSkills } from "./builtins";
import { parseSkillFrontmatter } from "./frontmatter";

describe("seedBuiltinSkills", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset().mockResolvedValue(null);
    const createMock = vi.fn().mockImplementation(({ data }: { data: unknown }) => data);
    vi.mocked(db.skill.create).mockReset();
    vi.mocked(db.skill.create).mockImplementation(createMock as never);
  });

  it("seeds builtin skills from a root directory", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "builtin-"));
    const dir = path.join(base, "builtin-skill");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), "---\nname: builtin-skill\ndescription: d\n---\n\nbody\n");
    await seedBuiltinSkills(base);
    expect(db.skill.create).toHaveBeenCalled();
    const arg = vi.mocked(db.skill.create).mock.calls[0]?.[0] as { data: { slug: string; source: string; instructions: string } };
    expect(arg.data.slug).toBe("builtin-skill");
    expect(arg.data.source).toBe("BUILTIN");
    expect(arg.data.instructions).toBe("\nbody\n");
  });

  it("ships valid built-in skill definitions", async () => {
    const entries = await fs.readdir(BUILTIN_SKILLS_DIR, { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory());
    expect(dirs.length).toBeGreaterThanOrEqual(2);
    for (const dir of dirs) {
      const content = await fs.readFile(path.join(BUILTIN_SKILLS_DIR, dir.name, "SKILL.md"), "utf8");
      expect(parseSkillFrontmatter(content).ok).toBe(true);
    }
  });

  it("re-seeding preserves enabled and refreshes all parsed metadata", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "builtin-"));
    const dir = path.join(base, "memory-curation");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, "SKILL.md");
    await fs.writeFile(file, "---\nname: Memory Curation\ndescription: Curates memory\nversion: 2\nlicense: MIT\nallowed-tools: [propose_memory]\nmetadata:\n  reviewed: true\n---\n\nbody\n");
    const update = vi.fn().mockResolvedValue({});
    vi.mocked(db.skill.update).mockImplementation(update as never);
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "s1", slug: "memory-curation", version: "1", license: "old", enabled: true, source: "BUILTIN" } as never);
    await seedBuiltinSkills(base);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "s1" },
      data: expect.objectContaining({
        version: "2",
        license: "MIT",
        allowedTools: ["propose_memory"],
        metadata: { reviewed: true },
      })
    }));
  });
});
