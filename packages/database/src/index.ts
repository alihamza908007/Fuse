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
  AutomationRule,
  ProactivityFinding,
  ProactivityNotification,
  ProactivityReminder,
  ProactivitySchedule,
  ProactivityScheduleOccurrence,
  ProactivityStoredIntent,
  StandingInstruction,
  SystemEvent
} from "@prisma/client";
export { checkDatabase } from "./health";
export { createPrismaClient, db } from "./client";
export {
  createApprovedRootWithAudit,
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
