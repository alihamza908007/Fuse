import * as z from "zod";

export const SkillSourceSchema = z.enum(["BUILTIN", "IMPORTED", "EXTERNAL"]);
export const SkillMatchReasonSchema = z.enum(["AUTO", "MANUAL"]);
export const SkillUsageOutcomeSchema = z.enum(["UNKNOWN", "COMPLETED", "FAILED", "CANCELLED"]);
export const McpTransportSchema = z.enum(["STDIO", "HTTP"]);
export const McpServerStatusSchema = z.enum(["UNKNOWN", "TEST_SUCCEEDED", "ERROR"]);

export const SkillSchema = z.object({
  id: z.string().min(1).max(100),
  slug: z.string().min(1).max(64),
  name: z.string().min(1).max(500),
  description: z.string().max(10_000),
  version: z.string().max(200).nullable().optional(),
  license: z.string().max(200).nullable().optional(),
  source: SkillSourceSchema,
  originPath: z.string().max(1000).nullable().optional(),
  storagePath: z.string().max(1000).nullable().optional(),
  instructions: z.string().max(1_000_000),
  allowedTools: z.array(z.string().min(1).max(200)).max(100),
  metadata: z.unknown().optional(),
  permissions: z.unknown().optional(),
  enabled: z.boolean(),
  contentHash: z.string().min(1),
  bundleHash: z.string().min(1)
});

export const SkillUsageSchema = z.object({
  id: z.string().min(1).max(100),
  skillId: z.string().min(1).max(100),
  runId: z.string().min(1).max(100),
  taskId: z.string().max(100).nullable().optional(),
  matchedBy: SkillMatchReasonSchema,
  outcome: SkillUsageOutcomeSchema,
  durationMs: z.number().int().min(0).nullable().optional(),
  createdAt: z.date()
});

export const SkillSettingsSchema = z.object({
  roots: z.array(z.object({
    id: z.string().min(1).max(100),
    label: z.string().min(1).max(200),
    path: z.string().max(1000),
    enabled: z.boolean()
  })).max(50),
  autoMatchLimit: z.number().int().min(1).max(10).default(3),
  minScore: z.number().min(0).max(1).default(0.35),
  maxInstructionsChars: z.number().int().min(1).max(100_000).default(6000)
});

export const SkillImportJobSchema = z.object({
  kind: z.literal("skill_import"),
  skillId: z.string().min(1).max(100),
  bundleHash: z.string().min(1)
});

export const SkillSummarySchema = SkillSchema.omit({ instructions: true }).extend({
  usageCount: z.number().int().min(0)
});

export const RedactedSecretSchema = z.object({
  key: z.string().min(1).max(200),
  value: z.literal("<redacted>").optional()
});

export const McpToolSchema = z.object({
  id: z.string().min(1).max(100),
  serverId: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  exposedName: z.string().min(1).max(200),
  description: z.string().max(10_000),
  inputSchema: z.unknown(),
  enabled: z.boolean(),
  exposable: z.boolean(),
  blockedReason: z.string().nullable().optional(),
  definitionHash: z.string().min(1),
  permissionVersion: z.number().int().min(0),
  discoveredAt: z.date()
});

export const McpServerSchema = z.object({
  id: z.string().min(1).max(100),
  slug: z.string().min(1).max(64),
  name: z.string().min(1).max(500),
  transport: McpTransportSchema,
  command: z.string().max(1000).nullable().optional(),
  args: z.array(z.string().min(1).max(500)),
  env: z.array(RedactedSecretSchema).optional(),
  url: z.string().max(1000).nullable().optional(),
  headers: z.array(RedactedSecretSchema).optional(),
  enabled: z.boolean(),
  authorizedAt: z.date().nullable().optional(),
  allowPrivateNetwork: z.boolean().optional(),
  status: McpServerStatusSchema,
  lastError: z.string().nullable().optional(),
  lastCheckedAt: z.date().nullable().optional(),
  toolsComplete: z.boolean(),
  tools: z.array(McpToolSchema)
});

export const McpServerInputSchema = z.object({
  name: z.string().min(1).max(500),
  transport: McpTransportSchema,
  command: z.string().max(1000).nullable().optional(),
  args: z.array(z.string().max(500)).optional(),
  env: z.record(z.string(), z.string()).optional(),
  clearEnv: z.boolean().optional(),
  url: z.string().max(1000).nullable().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  clearHeaders: z.boolean().optional(),
  allowPrivateNetwork: z.boolean().optional()
});

export const McpPreviewSchema = z.object({
  transport: McpTransportSchema,
  command: z.string().nullable().optional(),
  args: z.array(z.string()),
  env: z.array(RedactedSecretSchema),
  url: z.string().nullable().optional(),
  headers: z.array(RedactedSecretSchema),
  allowPrivateNetwork: z.boolean()
});

export const McpAuthorizationSchema = z.object({
  confirm: z.literal(true),
  previewToken: z.string().min(1).max(255)
});

export const ExtensionsJobSchema = z.union([
  z.object({ kind: z.literal("skills_discover") }).strict(),
  z.object({ kind: z.literal("skill_enable"), skillId: z.string().min(1).max(100) }).strict(),
  z.object({ kind: z.literal("skill_disable"), skillId: z.string().min(1).max(100) }).strict(),
  SkillImportJobSchema,
  z.object({ kind: z.literal("mcp_test"), serverId: z.string().min(1).max(100), revision: z.number().int().min(0), configHash: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("mcp_invalidate"), serverId: z.string().min(1).max(100), revision: z.number().int().min(0) }).strict()
]);

export type Skill = z.infer<typeof SkillSchema>;
export type SkillSummary = z.infer<typeof SkillSummarySchema>;
export type SkillUsage = z.infer<typeof SkillUsageSchema>;
export type SkillSettings = z.infer<typeof SkillSettingsSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type McpTool = z.infer<typeof McpToolSchema>;
export type ExtensionsJobData = z.infer<typeof ExtensionsJobSchema>;
