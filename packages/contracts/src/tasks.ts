import * as z from "zod";

export const TaskStatusSchema = z.enum(["PENDING", "RUNNING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED"]);
export const TaskStepStatusSchema = z.enum(["PENDING", "RUNNING", "WAITING_APPROVAL", "COMPLETED", "FAILED", "SKIPPED"]);
export const TaskActionSchema = z.enum(["pause", "resume", "cancel", "retry"]);

export const AgentRunJobSchema = z.object({ runId: z.string().min(1).max(100) });
export const TaskJobSchema = z.object({ taskId: z.string().min(1).max(100) });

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
  conversationId: z.string().min(1).max(100).optional(),
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

export const RetentionPreviewSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  items: z.array(z.object({ id: z.string(), taskId: z.string(), relativePath: z.string(), size: z.number().int().nonnegative() }))
});

export const TaskStepSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  ordinal: z.number().int().positive(),
  title: z.string(),
  instruction: z.string(),
  status: TaskStepStatusSchema,
  output: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const TaskCheckpointSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  sequence: z.number().int().positive(),
  stepId: z.string().nullable(),
  state: z.unknown(),
  createdAt: z.iso.datetime()
});

export const TaskLogSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  sequence: z.number().int().positive(),
  stepId: z.string().nullable(),
  level: z.enum(["info", "warn", "error"]),
  type: z.string(),
  message: z.string(),
  data: z.unknown().nullable(),
  createdAt: z.iso.datetime()
});

export const ArtifactSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  relativePath: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdBy: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable()
});

export const ApprovalPayloadSchema = z.object({
  scope: z.literal("task-workspace"),
  directory: z.string().min(1).max(100),
  requestedPaths: z.array(z.string().min(1).max(500)).min(1)
});

export const ApprovalSchema = z.object({
  id: z.string(),
  kind: z.literal("ARTIFACT_WRITE"),
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "EXPIRED"]),
  taskId: z.string().nullable(),
  stepId: z.string().nullable(),
  payload: ApprovalPayloadSchema,
  reason: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  renewedFromId: z.string().nullable(),
  createdAt: z.iso.datetime()
});

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  instruction: z.string(),
  status: TaskStatusSchema,
  plan: z.unknown().nullable(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  priority: z.number().int(),
  attempt: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  conversationId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
  heartbeatAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
});

export const TaskDetailSchema = TaskSchema.extend({
  steps: z.array(TaskStepSchema),
  checkpoints: z.array(TaskCheckpointSchema),
  logs: z.array(TaskLogSchema),
  artifacts: z.array(ArtifactSchema),
  approvals: z.array(ApprovalSchema)
});

export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskStepStatus = z.infer<typeof TaskStepStatusSchema>;
export type TaskAction = z.infer<typeof TaskActionSchema>;
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;
export type ListTasksQuery = z.infer<typeof ListTasksQuerySchema>;
export type Task = z.infer<typeof TaskSchema>;
export type TaskStep = z.infer<typeof TaskStepSchema>;
export type TaskCheckpoint = z.infer<typeof TaskCheckpointSchema>;
export type TaskLog = z.infer<typeof TaskLogSchema>;
export type Artifact = z.infer<typeof ArtifactSchema>;
export type Approval = z.infer<typeof ApprovalSchema>;
export type TaskDetail = z.infer<typeof TaskDetailSchema>;
export type AgentRunJobData = z.infer<typeof AgentRunJobSchema>;
export type TaskJobData = z.infer<typeof TaskJobSchema>;
