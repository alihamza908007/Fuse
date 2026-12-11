import * as z from "zod";

export const ProactivityScheduleSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  cron: z.string().min(1),
  enabled: z.boolean(),
  payload: z.unknown().optional()
});

export const ProactivityReminderSchema = z.object({
  id: z.string().min(1).max(100),
  kind: z.enum(["ONE_TIME", "RECURRING"]),
  title: z.string().min(1).max(200).optional(),
  message: z.string().max(2000).nullable().optional(),
  dueAt: z.date().optional(),
  recurrence: z.unknown().optional(),
  source: z.object({ type: z.enum(["TASK", "MESSAGE"]), id: z.string().min(1) }).optional(),
  status: z.enum(["ACTIVE", "COMPLETED", "DISMISSED"])
});

export const SystemEventSchema = z.object({
  id: z.string().min(1).max(100),
  sourceType: z.enum(["TASK", "MESSAGE", "AGENT_RUN", "APP", "SCHEDULE", "REMINDER"]),
  sourceId: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(["PENDING", "PROCESSING", "PROCESSED", "FAILED"]),
  matchedRuleId: z.string().optional(),
  action: z.string().optional(),
  result: z.unknown().optional()
});

export const ProactivityNotificationSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  dedupeKey: z.string().min(1),
  severity: z.enum(["INFO", "WARNING", "ERROR"]),
  title: z.string().min(1),
  message: z.string(),
  status: z.string().optional(),
  read: z.boolean().optional()
});

export const AutomationRuleSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  match: z.unknown().optional(),
  action: z.enum(["IGNORE", "STORE", "CREATE_TASK", "RECOMMEND", "NOTIFY", "REQUEST_APPROVAL"]),
  params: z.unknown().optional(),
  priority: z.number().int(),
  enabled: z.boolean()
});

export const AutomationActionSchema = z.enum(["IGNORE", "STORE", "CREATE_TASK", "RECOMMEND", "NOTIFY", "REQUEST_APPROVAL"]);

export const ProactivityJobSchema = z.union([
  z.object({ scheduleId: z.string().min(1).max(100), occurrenceKey: z.string().min(1).max(300) }).strict(),
  z.object({ reminderId: z.string().min(1).max(100), occurrenceKey: z.string().min(1).max(300) }).strict()
]);

export type ProactivityJobData = z.infer<typeof ProactivityJobSchema>;
