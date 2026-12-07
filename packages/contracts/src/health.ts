import * as z from "zod";

export const DependencyStatusSchema = z.enum(["ok", "degraded", "offline", "error"]);

export const HealthStatusSchema = z.object({
  status: DependencyStatusSchema,
  app: z.object({
    name: z.literal("fuse"),
    version: z.string(),
    uptimeSeconds: z.number().int().nonnegative()
  }),
  database: z.object({
    status: DependencyStatusSchema,
    latencyMs: z.number().nonnegative().nullable(),
    message: z.string().optional()
  }),
  ollama: z.object({
    status: DependencyStatusSchema,
    version: z.string().nullable(),
    modelCount: z.number().int().nonnegative(),
    latencyMs: z.number().nonnegative().nullable(),
    message: z.string().optional()
  }),
  worker: z.object({
    status: DependencyStatusSchema,
    lastSeenAt: z.iso.datetime().nullable(),
    message: z.string().optional()
  }),
  memory: z.object({
    status: DependencyStatusSchema,
    fileCount: z.number().int().nonnegative(),
    message: z.string().optional()
  }),
  checkedAt: z.iso.datetime()
});

export type HealthStatus = z.infer<typeof HealthStatusSchema>;
export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
