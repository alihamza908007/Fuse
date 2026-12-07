import * as z from "zod";
import { ModelInfoSchema, ModelRoleNameSchema, ModelRoleSchema } from "./models";

export const SetupStateSchema = z.object({
  ollamaReachable: z.boolean(),
  models: z.array(ModelInfoSchema),
  roles: z.array(ModelRoleSchema),
  missingRoles: z.array(ModelRoleNameSchema),
  memoryReady: z.boolean(),
  workspaceReady: z.boolean(),
  workerOnline: z.boolean(),
  databaseReady: z.boolean()
});

export const AuditEventSummarySchema = z.object({
  id: z.string(),
  action: z.string(),
  targetType: z.string(),
  createdAt: z.iso.datetime()
});

export const StatusResponseSchema = SetupStateSchema.extend({
  memoryFileCount: z.number().int().nonnegative(),
  recentAudit: z.array(AuditEventSummarySchema)
});

export type SetupState = z.infer<typeof SetupStateSchema>;
export type StatusResponse = z.infer<typeof StatusResponseSchema>;
