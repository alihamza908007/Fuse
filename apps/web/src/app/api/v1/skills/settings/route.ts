import { SkillSettingsSchema } from "@fuse/contracts";
import { recordAuditEvent } from "@fuse/database";
import { getSkillSettings, setSkillSettings } from "@fuse/extensions";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const settings = await getSkillSettings();
    return Response.json({ settings });
  } catch (error) {
    console.error("Skill settings load failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "SKILLS_UNAVAILABLE", message: "Skill settings are temporarily unavailable." } }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const input = await request.json().catch(() => null);
  const parsed = SkillSettingsSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return Response.json({ error: { code: "INVALID_SETTINGS", message: "Invalid skill settings." } }, { status: 422 });
  }
  try {
    const before = await getSkillSettings();
    await setSkillSettings(parsed.data);
    await recordAuditEvent({
      actor: "user",
      action: "skill_settings_updated",
      targetType: "skill_settings",
      targetId: "extensions.skills",
      metadata: {
        roots: parsed.data.roots.length,
        autoMatchLimit: parsed.data.autoMatchLimit,
        minScore: parsed.data.minScore,
        maxInstructionsChars: parsed.data.maxInstructionsChars
      }
    }).catch(() => undefined);
    if (JSON.stringify(before.roots) !== JSON.stringify(parsed.data.roots)) {
      await enqueueExtensionsJob(await getBoss(), { kind: "skills_discover" });
    }
    return Response.json({ settings: parsed.data });
  } catch (error) {
    console.error("Skill settings could not be saved", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "SETTINGS_UNAVAILABLE", message: "Skill settings could not be saved." } }, { status: 503 });
  }
}
