import * as z from "zod";
import { db } from "@fuse/database";

export const MEMORY_DREAM_SCHEDULE_KEY = "memory.dream.schedule";
export const PROACTIVITY_QUIET_HOURS_KEY = "proactivity.quietHours";

export const MemoryDreamScheduleSchema = z.object({
  enabled: z.boolean().default(false),
  intervalHours: z.number().int().min(1).max(720).default(24),
  lookbackDays: z.number().int().min(1).max(31).default(7),
  batchLimit: z.number().int().min(1).max(20).default(5)
}).strict();

export type MemoryDreamSchedule = z.infer<typeof MemoryDreamScheduleSchema>;

export const DEFAULT_MEMORY_DREAM_SCHEDULE: MemoryDreamSchedule = MemoryDreamScheduleSchema.parse({});

export async function getMemoryDreamSchedule(): Promise<MemoryDreamSchedule> {
  const setting = await db.appSetting.findUnique({ where: { key: MEMORY_DREAM_SCHEDULE_KEY }, select: { value: true } });
  if (!setting) return DEFAULT_MEMORY_DREAM_SCHEDULE;
  const parsed = MemoryDreamScheduleSchema.safeParse(setting.value);
  return parsed.success ? parsed.data : DEFAULT_MEMORY_DREAM_SCHEDULE;
}

export async function setMemoryDreamSchedule(input: unknown): Promise<MemoryDreamSchedule> {
  const schedule = MemoryDreamScheduleSchema.parse(input);
  await db.appSetting.upsert({
    where: { key: MEMORY_DREAM_SCHEDULE_KEY },
    update: { value: schedule as never },
    create: { key: MEMORY_DREAM_SCHEDULE_KEY, value: schedule as never }
  });
  return schedule;
}

/** Quiet hours schema: { enabled, start, end } with HH:mm values and overnight support. */
const HHMMSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const ProactivityQuietHoursSchema = z.object({
  enabled: z.boolean().default(false),
  start: HHMMSchema,
  end: HHMMSchema
}).strict();

export type ProactivityQuietHours = z.infer<typeof ProactivityQuietHoursSchema>;

export const DEFAULT_PROACTIVITY_QUIET_HOURS: ProactivityQuietHours = { enabled: false, start: "00:00", end: "00:00" };

export async function getProactivityQuietHours(): Promise<ProactivityQuietHours> {
  const setting = await db.appSetting.findUnique({ where: { key: PROACTIVITY_QUIET_HOURS_KEY }, select: { value: true } });
  if (!setting) return DEFAULT_PROACTIVITY_QUIET_HOURS;
  const parsed = ProactivityQuietHoursSchema.safeParse(setting.value);
  return parsed.success ? parsed.data : DEFAULT_PROACTIVITY_QUIET_HOURS;
}

export async function setProactivityQuietHours(input: unknown): Promise<ProactivityQuietHours> {
  const quietHours = ProactivityQuietHoursSchema.parse(input);
  await db.appSetting.upsert({
    where: { key: PROACTIVITY_QUIET_HOURS_KEY },
    update: { value: quietHours as never },
    create: { key: PROACTIVITY_QUIET_HOURS_KEY, value: quietHours as never }
  });
  return quietHours;
}

function minutesSinceMidnight(hhmm: string): number {
  const parts = hhmm.split(":");
  if (parts.length !== 2) return 0;
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  return hours * 60 + minutes;
}

/**
 * Returns true when `now` falls inside the configured quiet window, evaluated
 * in system-local time. Overnight windows (end before start) wrap past
 * midnight. A window whose start equals its end is treated as empty.
 */
export function isQuietHoursActive(now: Date, quietHours: ProactivityQuietHours): boolean {
  if (!quietHours.enabled) return false;
  const startMinutes = minutesSinceMidnight(quietHours.start);
  const endMinutes = minutesSinceMidnight(quietHours.end);
  if (startMinutes === endMinutes) return false;
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  if (endMinutes > startMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

/**
 * UTC-day bounded window used by scheduled runs; lookback includes the current day.
 */
export function resolveDreamWindow(now: Date, lookbackDays: number): { windowStart: Date; windowEnd: Date } {
  const day = 86_400_000;
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (lookbackDays - 1) * day);
  return { windowStart, windowEnd: new Date(now) };
}
