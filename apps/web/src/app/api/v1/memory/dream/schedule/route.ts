import { db, recordAuditEvent } from "@fuse/database";
import { MemoryDreamScheduleSchema, getMemoryDreamSchedule, setMemoryDreamSchedule } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const [schedule, latestScheduledRun, activeRun] = await Promise.all([
    getMemoryDreamSchedule(),
    db.dreamRun.findFirst({
      where: { trigger: "SCHEDULED" },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, summary: true, error: true, windowStart: true, windowEnd: true, createdAt: true, startedAt: true, completedAt: true }
    }),
    db.dreamRun.findFirst({ where: { status: { in: ["QUEUED", "RUNNING"] } }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, trigger: true, createdAt: true } })
  ]);
  return Response.json({ schedule, latestScheduledRun, activeRun });
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = MemoryDreamScheduleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: { code: "INVALID_DREAM_SCHEDULE", message: "Enable scheduling and choose an interval of 1–720 hours, a lookback of 1–31 days and a batch limit of 1–20." } }, { status: 422 });
  }
  const schedule = await setMemoryDreamSchedule(parsed.data);
  await recordAuditEvent({ actor: "user", action: "memory_dream_schedule_updated", targetType: "app_setting", targetId: "memory.dream.schedule", metadata: schedule }).catch(() => undefined);
  return Response.json({ schedule });
}
