import { z } from "zod";
import { recordAuditEvent } from "@fuse/database";
import { getProactivityQuietHours, PROACTIVITY_QUIET_HOURS_KEY, ProactivityQuietHoursSchema, setProactivityQuietHours } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({
  enabled: z.boolean(),
  start: z.string(),
  end: z.string()
}).strict();

export async function GET() {
  return Response.json(await getProactivityQuietHours());
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !ProactivityQuietHoursSchema.safeParse(parsed.data).success) {
    return Response.json({ error: { code: "INVALID_QUIET_HOURS", message: "Quiet hours require enabled, start and end in HH:mm." } }, { status: 422 });
  }
  const quietHours = await setProactivityQuietHours(parsed.data);
  await recordAuditEvent({ actor: "user", action: "proactivity_quiet_hours_updated", targetType: "app_setting", targetId: PROACTIVITY_QUIET_HOURS_KEY, metadata: quietHours }).catch(() => undefined);
  return Response.json(quietHours);
}
