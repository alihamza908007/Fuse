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
import { seedBuiltinSkills } from "./builtins";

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
    const arg = vi.mocked(db.skill.create).mock.calls[0]?.[0] as { data: { slug: string; source: string } };
    expect(arg.data.slug).toBe("builtin-skill");
    expect(arg.data.source).toBe("BUILTIN");
  });
});
