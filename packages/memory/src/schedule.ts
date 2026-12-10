import * as z from "zod";
import { db } from "@fuse/database";

export const MEMORY_DREAM_SCHEDULE_KEY = "memory.dream.schedule";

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

/** UTC-day bounded window used by scheduled runs; lookback includes the current day. */
export function resolveDreamWindow(now: Date, lookbackDays: number): { windowStart: Date; windowEnd: Date } {
  const day = 86_400_000;
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (lookbackDays - 1) * day);
  return { windowStart, windowEnd: new Date(now) };
}
