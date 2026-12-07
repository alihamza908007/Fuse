import * as z from "zod";

export const ModelRoleNameSchema = z.enum([
  "primary",
  "fast",
  "memory",
  "embedding",
  "vision"
]);

export const ModelInfoSchema = z.object({
  name: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
  capabilities: z.array(z.string()),
  contextLength: z.number().int().positive().nullable(),
  parameterSize: z.string().nullable(),
  quantization: z.string().nullable()
});

export const ModelRoleSchema = z.object({
  role: ModelRoleNameSchema,
  modelName: z.string().min(1).nullable(),
  enabled: z.boolean(),
  requiredCapabilities: z.array(z.string())
});

export type ModelRoleName = z.infer<typeof ModelRoleNameSchema>;
export type ModelInfo = z.infer<typeof ModelInfoSchema>;
export type ModelRole = z.infer<typeof ModelRoleSchema>;
