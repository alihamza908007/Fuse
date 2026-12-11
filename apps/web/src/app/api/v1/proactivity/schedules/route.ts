import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { parseCron } from "@fuse/contracts";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ id: z.string().min(1).max(100).optional(), name: z.string().min(1), cron: z.string().min(1), enabled: z.boolean() }).strict();

export async function GET() {
  return Response.json(await db.proactivitySchedule.findMany({ orderBy: { createdAt: "desc" } }));
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_PROACTIVITY_SCHEDULE", message: "Schedule fields are invalid." } }, { status: 422 });
  if (!parseCron(parsed.data.cron)) return Response.json({ error: { code: "INVALID_CRON", message: "Schedule cron is not supported." } }, { status: 422 });
  const { id, ...data } = parsed.data;
  let schedule;
  if (id) {
    const existing = await db.proactivitySchedule.findUnique({ where: { id } });
    if (!existing) return Response.json({ error: { code: "NOT_FOUND", message: "Schedule not found." } }, { status: 404 });
    schedule = await db.proactivitySchedule.update({ where: { id }, data });
  } else {
    schedule = await db.proactivitySchedule.create({ data });
  }
  await recordAuditEvent({ actor: "user", action: "proactivity_schedule_saved", targetType: "proactivity_schedule", targetId: schedule.id, metadata: { name: schedule.name } }).catch(() => undefined);
  return Response.json({ schedule });
}
