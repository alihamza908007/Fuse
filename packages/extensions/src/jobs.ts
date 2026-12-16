import { db, recordAuditEvent } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { getSkillSettings } from "./settings";
import { discoverSkills } from "./discovery";
import { importSkill } from "./import";
import { runMcpInvalidateJob, runMcpTestJob } from "./mcp/jobs";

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

async function auditSkillImport(skillId: string, action: string): Promise<void> {
  await recordAuditEvent({ actor: "worker", action, targetType: "skill", targetId: skillId });
}

export async function handleExtensionsJob(job: { data?: unknown }): Promise<void> {
  const data = (job.data ?? job) as {
    kind?: string;
    skillId?: string;
    bundleHash?: string;
    serverId?: string;
    revision?: number;
    configHash?: string;
  };
  if (!data || typeof data !== "object") return;
  if (data.kind === "skills_discover") {
    await runSkillDiscovery();
  } else if (data.kind === "skill_enable" || data.kind === "skill_disable") {
    await handleSkillJob(job);
  } else if (data.kind === "mcp_test" && data.serverId && typeof data.revision === "number" && data.configHash) {
    await runMcpTestJob({
      kind: "mcp_test",
      serverId: data.serverId,
      revision: data.revision,
      configHash: data.configHash
    });
  } else if (data.kind === "mcp_invalidate" && data.serverId && typeof data.revision === "number") {
    await runMcpInvalidateJob({
      kind: "mcp_invalidate",
      serverId: data.serverId,
      revision: data.revision
    });
  } else if (data.kind === "skill_import" && data.skillId && data.bundleHash) {
    await auditSkillImport(data.skillId, "skill_import_requested");
    const memoryRoot = loadEnv().FUSE_MEMORY_DIR;
    const result = await importSkill({ skillId: data.skillId, bundleHash: data.bundleHash }, memoryRoot);
    if (result.ok) {
      await auditSkillImport(result.skillId, "skill_imported");
    } else if (result.code === "SKILL_CHANGED") {
      await auditSkillImport(data.skillId, "skill_import_rejected_stale");
    } else {
      await auditSkillImport(data.skillId, "skill_import_failed");
    }
  }
}
