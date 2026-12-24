import { z } from "zod";
import { db } from "@fuse/database";
import {
  MEMORY_DREAM_SCHEDULE_KEY,
  MemoryDreamScheduleSchema,
  PROACTIVITY_QUIET_HOURS_KEY,
  ProactivityQuietHoursSchema,
  type MemoryDreamSchedule,
  type ProactivityQuietHours
} from "@fuse/memory";
import { isSameOriginMutation } from "../../../../lib/local-origin";
import { buildSettingsResponse } from "../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const QuietHoursInput = z
  .object({
    enabled: z.boolean(),
    start: z.string().regex(HHMM_PATTERN),
    end: z.string().regex(HHMM_PATTERN)
  })
  .strict();

const DreamScheduleInput = z
  .object({
    enabled: z.boolean(),
    intervalHours: z.number().int().min(1).max(720),
    lookbackDays: z.number().int().min(1).max(31),
    batchLimit: z.number().int().min(1).max(20)
  })
  .strict();

const PatchInput = z
  .object({
    quietHours: QuietHoursInput.optional(),
    dreamSchedule: DreamScheduleInput.optional()
  })
  .strict()
  .refine((value) => value.quietHours !== undefined || value.dreamSchedule !== undefined);

const INVALID_SETTINGS_MESSAGE =
  "Quiet hours require enabled, start and end in HH:mm. The dream schedule requires an interval of 1–720 hours, a lookback of 1–31 days and a batch limit of 1–20.";

type SettingUpdate = { key: string; value: unknown; action: string };

function unavailableResponse(): Response {
  return Response.json(
    { error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." } },
    { status: 503 }
  );
}

export async function GET() {
  try {
    return Response.json(await buildSettingsResponse());
  } catch {
    return unavailableResponse();
  }
}

export async function PATCH(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const parsed = PatchInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: { code: "INVALID_SETTINGS", message: INVALID_SETTINGS_MESSAGE } },
      { status: 422 }
    );
  }

  const updates: SettingUpdate[] = [];
  const saved: { quietHours?: ProactivityQuietHours; dreamSchedule?: MemoryDreamSchedule } = {};
  if (parsed.data.quietHours !== undefined) {
    const quietHours = ProactivityQuietHoursSchema.safeParse(parsed.data.quietHours);
    if (!quietHours.success) {
      return Response.json(
        { error: { code: "INVALID_SETTINGS", message: INVALID_SETTINGS_MESSAGE } },
        { status: 422 }
      );
    }
    saved.quietHours = quietHours.data;
    updates.push({
      key: PROACTIVITY_QUIET_HOURS_KEY,
      value: quietHours.data,
      action: "proactivity_quiet_hours_updated"
    });
  }
  if (parsed.data.dreamSchedule !== undefined) {
    const dreamSchedule = MemoryDreamScheduleSchema.safeParse(parsed.data.dreamSchedule);
    if (!dreamSchedule.success) {
      return Response.json(
        { error: { code: "INVALID_SETTINGS", message: INVALID_SETTINGS_MESSAGE } },
        { status: 422 }
      );
    }
    saved.dreamSchedule = dreamSchedule.data;
    updates.push({
      key: MEMORY_DREAM_SCHEDULE_KEY,
      value: dreamSchedule.data,
      action: "memory_dream_schedule_updated"
    });
  }

  try {
    await db.$transaction(async (tx) => {
      for (const update of updates) {
        await tx.appSetting.upsert({
          where: { key: update.key },
          update: { value: update.value as never },
          create: { key: update.key, value: update.value as never }
        });
        await tx.auditEvent.create({
          data: {
            actor: "user",
            action: update.action,
            targetType: "app_setting",
            targetId: update.key,
            metadata: update.value as never
          }
        });
      }
    });
  } catch {
    return unavailableResponse();
  }

  try {
    return Response.json(await buildSettingsResponse());
  } catch {
    return Response.json({
      saved,
      warning: "Settings were saved, but the latest settings could not be reloaded. Refresh before making further changes."
    });
  }
}
