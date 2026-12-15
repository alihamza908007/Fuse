import { db } from "@fuse/database";
import { SkillSettingsSchema, type SkillSettings } from "@fuse/contracts";

export const SKILL_SETTINGS_KEY = "extensions.skills";

export const DEFAULT_SKILL_SETTINGS = {
  roots: [
    { id: "opencode", label: "OpenCode", path: "~/.opencode/skills", enabled: true },
    { id: "claude", label: "Claude", path: "~/.claude/skills", enabled: true },
    { id: "agents", label: "Agents", path: "~/.agents/skills", enabled: true },
    { id: "project", label: "Project", path: ".opencode/skills", enabled: true }
  ],
  autoMatchLimit: 3,
  minScore: 0.35,
  maxInstructionsChars: 6000
} as const;

export async function getSkillSettings(): Promise<SkillSettings> {
  const setting = await db.appSetting.findUnique({ where: { key: SKILL_SETTINGS_KEY }, select: { value: true } });
  if (!setting) return DEFAULT_SKILL_SETTINGS as unknown as SkillSettings;
  const parsed = SkillSettingsSchema.safeParse(setting.value);
  return parsed.success ? parsed.data : (DEFAULT_SKILL_SETTINGS as unknown as SkillSettings);
}

export async function setSkillSettings(input: unknown): Promise<void> {
  const parsed = SkillSettingsSchema.parse(input);
  await db.appSetting.upsert({
    where: { key: SKILL_SETTINGS_KEY },
    update: { value: parsed as never },
    create: { key: SKILL_SETTINGS_KEY, value: parsed as never }
  });
}
