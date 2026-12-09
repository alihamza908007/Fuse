import * as z from "zod";

export const TaskStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "PAUSED",
  "COMPLETED",
  "FAILED",
  "CANCELLED"
]);

export const TaskStepStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "WAITING_APPROVAL",
  "COMPLETED",
  "FAILED",
  "SKIPPED"
]);

export const TaskActionSchema = z.enum(["pause", "resume", "cancel", "retry"]);

export const ApprovalKindSchema = z.enum(["ARTIFACT_WRITE"]);

export const ApprovalStatusSchema = z.enum(["PENDING", "APPROVED", "REJECTED", "EXPIRED"]);

export const TaskJobSchema = z.object({ taskId: z.string().min(1).max(100) });
export const AgentRunJobSchema = z.object({ runId: z.string().min(1).max(100) });

export const CreateTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  instruction: z.string().trim().min(1).max(20_000),
  conversationId: z.string().min(1).max(100).optional(),
  sourceMessageId: z.string().min(1).max(100).optional(),
  priority: z.number().int().min(-100).max(100).default(0),
  idempotencyKey: z.string().min(1).max(200).optional()
});

export const ListTasksQuerySchema = z.object({
  status: TaskStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(100).optional()
});

export const ApprovalDecisionInputSchema = z.object({
  decision: z.enum(["approve", "reject"])
});

export const RetentionItemSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  relativePath: z.string(),
  size: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime().nullable()
});

export const RetentionPreviewSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  items: z.array(RetentionItemSchema)
});

export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskStepStatus = z.infer<typeof TaskStepStatusSchema>;
export type TaskAction = z.infer<typeof TaskActionSchema>;
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type TaskJobData = z.infer<typeof TaskJobSchema>;
export type AgentRunJobData = z.infer<typeof AgentRunJobSchema>;
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;
export type ListTasksQuery = z.infer<typeof ListTasksQuerySchema>;
export type RetentionItem = z.infer<typeof RetentionItemSchema>;
export type RetentionPreview = z.infer<typeof RetentionPreviewSchema>;
