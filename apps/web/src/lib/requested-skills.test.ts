import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({ db: { skill: { findMany: vi.fn() } } }));

import { db } from "@fuse/database";
import { selectEnabledSkillSlugs } from "./requested-skills";

describe("selectEnabledSkillSlugs", () => {
  beforeEach(() => {
    vi.mocked(db.skill.findMany).mockReset();
  });

  it("selects only enabled BUILTIN/IMPORTED skills and ignores the rest", async () => {
    vi.mocked(db.skill.findMany).mockResolvedValue([{ slug: "builtin-1" }] as never);
    const result = await selectEnabledSkillSlugs(["builtin-1", "disabled-1", "external-1", "builtin-1"]);
    expect(result.selected).toEqual(["builtin-1"]);
    expect(result.ignored.sort()).toEqual(["disabled-1", "external-1"]);
    expect(db.skill.findMany).toHaveBeenCalledWith({
      where: { slug: { in: ["builtin-1", "disabled-1", "external-1"] }, enabled: true, source: { in: ["BUILTIN", "IMPORTED"] } },
      select: { slug: true }
    });
  });

  it("returns empty lists for an empty request", async () => {
    const result = await selectEnabledSkillSlugs([]);
    expect(result).toEqual({ selected: [], ignored: [] });
    expect(db.skill.findMany).not.toHaveBeenCalled();
  });

  it("treats every duplicate as ignored unless enabled", async () => {
    vi.mocked(db.skill.findMany).mockResolvedValue([] as never);
    const result = await selectEnabledSkillSlugs(["ghost"]);
    expect(result).toEqual({ selected: [], ignored: ["ghost"] });
  });
});
