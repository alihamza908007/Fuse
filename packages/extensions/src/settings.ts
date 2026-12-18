import * as os from "node:os";
import * as path from "node:path";
import { db } from "@fuse/database";
import { SkillSettingsSchema, type SkillSettings } from "@fuse/contracts";

export const SKILL_SETTINGS_KEY = "extensions.skills";

export const DEFAULT_SKILL_SETTINGS: SkillSettings = {
  roots: [
    { id: "opencode", label: "OpenCode", path: "~/.opencode/skills", enabled: true },
    { id: "claude", label: "Claude", path: "~/.claude/skills", enabled: true },
    { id: "agents", label: "Agents", path: "~/.agents/skills", enabled: true },
    { id: "project", label: "Project", path: ".opencode/skills", enabled: true }
  ],
  autoMatchLimit: 3,
  minScore: 0.35,
  maxInstructionsChars: 6000
};

export function resolveSkillRootPath(rootPath: string, homeDir: string = os.homedir()): string {
  let expanded = rootPath;
  if (rootPath === "~") expanded = homeDir;
  else if (rootPath.startsWith("~/") || rootPath.startsWith("~\\")) expanded = path.join(homeDir, rootPath.slice(2));
  return path.resolve(expanded);
}

export function defaultSkillSettings(): SkillSettings {
  const roots = [...DEFAULT_SKILL_SETTINGS.roots.map((root) => ({ ...root }))];
  const superpowers = process.env.FUSE_SUPERPOWERS_SKILLS_DIR?.trim();
  if (superpowers) {
    roots.push({ id: "superpowers", label: "Superpowers", path: superpowers, enabled: true });
  }
  return {
    roots,
    autoMatchLimit: DEFAULT_SKILL_SETTINGS.autoMatchLimit,
    minScore: DEFAULT_SKILL_SETTINGS.minScore,
    maxInstructionsChars: DEFAULT_SKILL_SETTINGS.maxInstructionsChars
  };
}

export async function getSkillSettings(): Promise<SkillSettings> {
  const setting = await db.appSetting.findUnique({ where: { key: SKILL_SETTINGS_KEY }, select: { value: true } });
  if (!setting) return defaultSkillSettings();
  const parsed = SkillSettingsSchema.safeParse(setting.value);
  return parsed.success ? parsed.data : defaultSkillSettings();
}

export async function setSkillSettings(input: unknown): Promise<void> {
  const parsed = SkillSettingsSchema.parse(input);
  await db.appSetting.upsert({
    where: { key: SKILL_SETTINGS_KEY },
    update: { value: parsed as never },
    create: { key: SKILL_SETTINGS_KEY, value: parsed as never }
  });
}
