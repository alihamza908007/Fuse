import { db, recordAuditEvent } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { ExtensionsJobSchema } from "@fuse/contracts";
import { getSkillSettings } from "./settings";
import { discoverSkills } from "./discovery";
import { importSkill } from "./import";
import { runMcpInvalidateJob, runMcpTestJob } from "./mcp/jobs";

export async function runSkillDiscovery(): Promise<{ skills: unknown[]; diagnostics: Array<{ path: string; reason: string }> }> {
  const settings = await getSkillSettings();
  const roots = settings.roots.filter((root) => root.enabled);
  const outcome = await discoverSkills(roots, { memoryRoot: loadEnv().FUSE_MEMORY_DIR });
  return outcome;
}

export async function handleSkillJob(job: { kind?: string; skillId?: string }): Promise<void> {
  const data = job;
  if (data && typeof data === "object" && (data.kind === "skill_enable" || data.kind === "skill_disable")) {
    if (!data.skillId) return;
    const skill = await db.skill.findUnique({ where: { id: data.skillId }, select: { id: true, source: true } });
    if (!skill) return;
    if (skill.source === "EXTERNAL") return;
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

async function auditSkillImport(skillId: string, action: string): Promise<void> {
  await recordAuditEvent({ actor: "worker", action, targetType: "skill", targetId: skillId });
}

export async function handleExtensionsJob(job: { data?: unknown }): Promise<void> {
  const payload = job?.data ?? job;
  const parsed = ExtensionsJobSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Invalid extensions job payload");
  }
  if (parsed.data.kind === "skills_discover") {
    await runSkillDiscovery();
  } else if (parsed.data.kind === "skill_enable" || parsed.data.kind === "skill_disable") {
    await handleSkillJob(parsed.data);
  } else if (parsed.data.kind === "mcp_test") {
    await runMcpTestJob(parsed.data);
  } else if (parsed.data.kind === "mcp_invalidate") {
    await runMcpInvalidateJob(parsed.data);
  } else if (parsed.data.kind === "skill_import") {
    await auditSkillImport(parsed.data.skillId, "skill_import_requested");
    const memoryRoot = loadEnv().FUSE_MEMORY_DIR;
    let result;
    try {
      result = await importSkill({ skillId: parsed.data.skillId, bundleHash: parsed.data.bundleHash }, memoryRoot);
    } catch (error) {
      await auditSkillImport(parsed.data.skillId, "skill_import_failed");
      throw error;
    }
    if (result.ok) {
      await auditSkillImport(result.skillId, "skill_imported");
    } else if (result.code === "SKILL_CHANGED") {
      await auditSkillImport(parsed.data.skillId, "skill_import_rejected_stale");
    } else {
      await auditSkillImport(parsed.data.skillId, "skill_import_failed");
    }
  }
}
