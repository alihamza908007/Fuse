import { db, recordAuditEvent } from "@fuse/database";
import { getSkillSettings } from "./settings";
import { discoverSkills } from "./discovery";

export async function runSkillDiscovery(): Promise<{ skills: unknown[]; diagnostics: Array<{ path: string; reason: string }> }> {
  const settings = await getSkillSettings();
  const roots = settings.roots.filter((root) => root.enabled);
  const outcome = await discoverSkills(roots);
  return outcome;
}

export async function handleSkillJob(job: { data?: unknown }): Promise<void> {
  const data = (job.data ?? job) as { kind?: string; skillId?: string };
  if (data && typeof data === "object" && (data.kind === "skill_enable" || data.kind === "skill_disable")) {
    if (!data.skillId) return;
    const skill = await db.skill.findUnique({ where: { id: data.skillId }, select: { id: true } });
    if (!skill) return;
    const enabled = data.kind === "skill_enable";
    await db.skill.update({ where: { id: skill.id }, data: { enabled } });
    await recordAuditEvent({
      actor: "worker",
      action: enabled ? "skill_enabled" : "skill_disabled",
      targetType: "skill",
      targetId: skill.id
    });
  }
}

export async function handleExtensionsJob(job: { data?: unknown }): Promise<void> {
  const data = (job.data ?? job) as { kind?: string };
  if (!data || typeof data !== "object") return;
  if (data.kind === "skills_discover") {
    await runSkillDiscovery();
  } else if (data.kind === "skill_enable" || data.kind === "skill_disable") {
    await handleSkillJob(job);
  }
}
