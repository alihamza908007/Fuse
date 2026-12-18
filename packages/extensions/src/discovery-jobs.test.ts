import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fuse/database")>();
  return {
    ...actual,
    db: {
      skill: {
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(({ data }: { data: unknown }) => data),
        update: vi.fn().mockImplementation(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({ id: where.id, ...data }))
      },
      auditEvent: { create: vi.fn().mockResolvedValue({}) }
    },
    recordAuditEvent: vi.fn().mockResolvedValue(undefined)
  };
});

vi.mock("./import", () => ({
  importSkill: vi.fn()
}));

import { db } from "@fuse/database";
import { discoverSkills } from "./discovery";
import { handleExtensionsJob } from "./jobs";
import { importSkill } from "./import";

const tempDirs: string[] = [];

async function temp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeSkill(dir: string, name: string, body = "body"): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} description\n---\n\n${body}\n`);
}

describe("discoverSkills imported sources and collisions", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset().mockResolvedValue(null);
    vi.mocked(db.skill.findMany).mockReset().mockResolvedValue([]);
    vi.mocked(db.skill.create).mockClear();
    vi.mocked(db.skill.update).mockClear();
  });

  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it("scans skills/imported under the memory root and upserts by storagePath as IMPORTED", async () => {
    const memoryRoot = await temp("fuse-memory-");
    await writeSkill(path.join(memoryRoot, "skills", "imported", "writer"), "Writer", "Updated imported body");
    const existing = { id: "existing", slug: "writer", storagePath: "skills/imported/writer", originPath: "/source/SKILL.md", enabled: true, source: "IMPORTED" };
    vi.mocked(db.skill.findUnique).mockResolvedValue(existing as never);

    const outcome = await discoverSkills([], { memoryRoot });
    expect(outcome.skills).toHaveLength(1);
    expect(db.skill.findUnique).toHaveBeenCalledWith({ where: { storagePath: "skills/imported/writer" } });
    expect(db.skill.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "existing" },
      data: expect.objectContaining({
        instructions: expect.stringContaining("Updated imported body"),
        source: "IMPORTED"
      })
    }));
    expect(db.skill.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ enabled: expect.anything() }) }));
  });

  it("creates orphaned imported copies as disabled IMPORTED rows", async () => {
    const memoryRoot = await temp("fuse-memory-");
    await writeSkill(path.join(memoryRoot, "skills", "imported", "orphan"), "Orphan");
    const outcome = await discoverSkills([], { memoryRoot });
    expect(outcome.skills).toHaveLength(1);
    expect(db.skill.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        source: "IMPORTED",
        storagePath: "skills/imported/orphan",
        enabled: false
      })
    }));
  });

  it("updates existing external rows in place without recomputing their slug", async () => {
    const root = await temp("fuse-skills-");
    await writeSkill(path.join(root, "writer"), "Writer");
    const file = path.join(root, "writer", "SKILL.md");
    const existing = { id: "row-1", slug: "writer-legacy", originPath: file, source: "EXTERNAL", enabled: false };
    vi.mocked(db.skill.findUnique).mockResolvedValue(existing as never);
    vi.mocked(db.skill.update).mockImplementation((({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({ ...existing, ...data })) as never);
    const outcome = await discoverSkills([{ id: "root", label: "Root", path: root, enabled: true }]);
    expect(outcome.skills[0]?.slug).toBe("writer-legacy");
    expect(db.skill.findUnique).toHaveBeenCalledWith({ where: { originPath: file } });
    expect(db.skill.create).not.toHaveBeenCalled();
  });
});

describe("extensions jobs", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findUnique).mockReset().mockResolvedValue(null);
    vi.mocked(db.skill.update).mockReset().mockResolvedValue({} as never);
  });

  it("rejects unknown job kinds through the shared schema", async () => {
    await expect(handleExtensionsJob({ data: { kind: "not_a_real_job" } })).rejects.toThrow(/invalid/i);
  });

  it("refuses to enable external skills in the worker", async () => {
    vi.mocked(db.skill.findUnique).mockResolvedValue({ id: "ext-1", source: "EXTERNAL" } as never);
    await handleExtensionsJob({ data: { kind: "skill_enable", skillId: "ext-1" } });
    expect(db.skill.update).not.toHaveBeenCalled();
  });

  it("audits failed imports when importSkill throws unexpectedly", async () => {
    vi.mocked(importSkill).mockRejectedValue(new Error("boom"));
    await expect(handleExtensionsJob({ data: { kind: "skill_import", skillId: "s1", bundleHash: "b" } })).rejects.toThrow("boom");
    const { recordAuditEvent } = await import("@fuse/database");
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "skill_import_failed",
      targetId: "s1"
    }));
  });
});
