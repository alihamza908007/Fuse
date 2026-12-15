import { SkillSettingsSchema } from "@fuse/contracts";
import { getSkillSettings, setSkillSettings } from "@fuse/extensions";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getSkillSettings();
  return Response.json({ settings });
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
  const before = await getSkillSettings();
  await setSkillSettings(parsed.data);
  if (JSON.stringify(before.roots) !== JSON.stringify(parsed.data.roots)) {
    // A root change enqueues worker-side discovery.
    await enqueueExtensionsJob(await getBoss(), { kind: "skills_discover" }).catch(() => undefined);
  }
  return Response.json({ settings: parsed.data });
}
