import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateInput = z.object({ kind: z.enum(["ONE_TIME", "RECURRING"]), dueAt: z.string().datetime({ offset: true }).optional(), source: z.object({ type: z.enum(["TASK", "MESSAGE"]), id: z.string().min(1) }).optional() }).strict();

const UpdateInput = z.object({ id: z.string().min(1).max(100), status: z.enum(["ACTIVE", "COMPLETED", "DISMISSED"]) }).strict();

export async function GET() {
  return Response.json(await db.proactivityReminder.findMany({ orderBy: { createdAt: "desc" } }));
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = CreateInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_REMINDER", message: "Reminder fields are invalid." } }, { status: 422 });
  if (parsed.data.kind === "ONE_TIME" && !parsed.data.dueAt) return Response.json({ error: { code: "INVALID_REMINDER", message: "A one-time reminder requires dueAt." } }, { status: 422 });
  const reminder = await db.proactivityReminder.create({
    data: {
      kind: parsed.data.kind,
      dueAt: parsed.data.dueAt ? new Date(parsed.data.dueAt) : null,
      sourceTaskId: parsed.data.source?.type === "TASK" ? parsed.data.source.id : null,
      sourceMessageId: parsed.data.source?.type === "MESSAGE" ? parsed.data.source.id : null
    }
  });
  await recordAuditEvent({ actor: "user", action: "proactivity_reminder_created", targetType: "proactivity_reminder", targetId: reminder.id, metadata: { kind: reminder.kind } }).catch(() => undefined);
  return Response.json({ reminder }, { status: 201 });
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = UpdateInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_REMINDER", message: "Reminder update fields are invalid." } }, { status: 422 });
  const reminder = await db.proactivityReminder.update({ where: { id: parsed.data.id }, data: { status: parsed.data.status } });
  await recordAuditEvent({ actor: "user", action: "proactivity_reminder_updated", targetType: "proactivity_reminder", targetId: reminder.id, metadata: { status: reminder.status } }).catch(() => undefined);
  return Response.json({ reminder });
}
