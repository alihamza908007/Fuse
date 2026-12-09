export { Prisma, PrismaClient } from "@prisma/client";
export type { ApprovedRoot, AuditEvent, WorkerHeartbeat, Task, TaskStep, TaskCheckpoint, TaskLog, Artifact, Approval, ToolExecution, ConversationTaskLink, TaskStatus, TaskStepStatus, ApprovalKind, ApprovalStatus } from "@prisma/client";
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
