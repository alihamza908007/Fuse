export { Prisma, PrismaClient } from "@prisma/client";
export type {
  AgentRun,
  Approval,
  Artifact,
  ApprovedRoot,
  AuditEvent,
  Conversation,
  ConversationTaskLink,
  Message,
  Task,
  TaskCheckpoint,
  TaskLog,
  TaskStep,
  ToolExecution,
  WorkerHeartbeat
} from "@prisma/client";
export type {
  ProactivityNotification,
  ProactivitySchedule,
  ProactivityReminder,
  ProactivityScheduleOccurrence,
  SystemEvent
} from "@prisma/client";
export { checkDatabase } from "./health";
export { createPrismaClient, db } from "./client";
export {
  getWorkerHeartbeat,
  listApprovedRoots,
  listModelRoles,
  listRecentAuditEvents,
  recordAuditEvent,
  saveModelRole,
  upsertApprovedRoot,
  upsertWorkerHeartbeat
} from "./repositories";
export type { ModelRole, ModelRoleName } from "@fuse/contracts";
