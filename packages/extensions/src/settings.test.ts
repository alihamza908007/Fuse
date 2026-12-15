import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@fuse/database", () => ({
  db: {
    appSetting: {
      findUnique: vi.fn(),
      upsert: vi.fn()
    }
  }
}));

import { db } from "@fuse/database";
import { getSkillSettings, setSkillSettings, DEFAULT_SKILL_SETTINGS } from "./settings";

describe("skill settings", () => {
  beforeEach(() => {
    vi.mocked(db.appSetting.findUnique).mockReset().mockResolvedValue(null);
    vi.mocked(db.appSetting.upsert).mockReset();
  });

  it("returns defaults when unset", async () => {
    const settings = await getSkillSettings();
    expect(settings.roots.length).toBeGreaterThan(0);
    expect(settings.autoMatchLimit).toBe(3);
  });

  it("returns stored settings", async () => {
    vi.mocked(db.appSetting.findUnique).mockResolvedValue({ key: "extensions.skills", value: { roots: [], autoMatchLimit: 1, minScore: 0.5, maxInstructionsChars: 100 } } as never);
    const settings = await getSkillSettings();
    expect(settings.autoMatchLimit).toBe(1);
    expect(settings.minScore).toBe(0.5);
    expect(settings.maxInstructionsChars).toBe(100);
  });

  it("setSkillSettings upserts", async () => {
    await setSkillSettings({ roots: DEFAULT_SKILL_SETTINGS.roots, autoMatchLimit: 2, minScore: 0.4, maxInstructionsChars: 500 });
    expect(db.appSetting.upsert).toHaveBeenCalled();
  });
});
