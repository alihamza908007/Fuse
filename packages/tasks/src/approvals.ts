import { db, type Approval, type Prisma } from "@fuse/database";
import type { ApprovalKind } from "@fuse/contracts";
import { withClaim } from "./claim";
import { appendTaskLog, appendTaskLogInTransaction } from "./log";

export interface ApprovalValidity {
  status: string;
  expiresAt: Date | null;
}

/** An approval is only usable while APPROVED and not past its expiry. */
export function isApprovalValid(approval: ApprovalValidity, now: Date = new Date()): boolean {
  if (approval.status !== "APPROVED") return false;
  return approval.expiresAt === null || approval.expiresAt.getTime() > now.getTime();
}

export async function findValidApproval(
  taskId: string,
  kind: ApprovalKind,
  now: Date = new Date()
): Promise<Approval | null> {
  const candidates = await db.approval.findMany({
    where: { taskId, kind, status: "APPROVED" },
    orderBy: { createdAt: "desc" }
  });
  return candidates.find((candidate) => isApprovalValid(candidate, now)) ?? null;
}

export interface RequestArtifactApprovalInput {
  taskId: string;
  generation?: number | null;
  stepId?: string | null;
  requestedPaths: string[];
  ttlHours: number;
  now?: Date;
}

/**
 * Returns the task's pending ARTIFACT_WRITE approval, or creates one. A new
 * request links `renewedFromId` to the most recent expired grant so an expired
 * approval is visibly renewed, never reused.
 */
export async function requestArtifactApproval(input: RequestArtifactApprovalInput): Promise<Approval> {
  const now = input.now ?? new Date();
  const request = async (tx: Prisma.TransactionClient): Promise<Approval> => {
    const pending = await tx.approval.findFirst({
      where: { taskId: input.taskId, kind: "ARTIFACT_WRITE", status: "PENDING" },
      orderBy: { createdAt: "desc" }
    });
    if (pending) return pending;

    const expired = await tx.approval.findFirst({
      where: {
        taskId: input.taskId,
        kind: "ARTIFACT_WRITE",
        status: "APPROVED",
        expiresAt: { lt: now }
      },
      orderBy: { createdAt: "desc" }
    });

    const payload: Prisma.InputJsonValue = {
      scope: "task-workspace",
      directory: input.taskId,
      requestedPaths: input.requestedPaths
    };
    const approval = await tx.approval.create({
      data: {
        kind: "ARTIFACT_WRITE",
        status: "PENDING",
        taskId: input.taskId,
        stepId: input.stepId ?? null,
        payload,
        expiresAt: new Date(now.getTime() + input.ttlHours * 3_600_000),
        renewedFromId: expired?.id ?? null
      }
    });
    await appendTaskLogInTransaction(tx, input.taskId, {
      level: "info",
      type: "approval.requested",
      message: "Artifact write requires approval.",
      stepId: input.stepId ?? null,
      data: { approvalId: approval.id, renewedFromId: approval.renewedFromId }
    });
    return approval;
  };

  if (input.generation === undefined || input.generation === null) {
    return db.$transaction(request);
  }
  return withClaim(input.taskId, input.generation, request);
}

export interface DecideApprovalInput {
  approvalId: string;
  decision: "approve" | "reject";
  ttlHours: number;
  now?: Date;
}

export async function decideApproval(input: DecideApprovalInput): Promise<Approval> {
  const now = input.now ?? new Date();
  const approval = await db.approval.findUniqueOrThrow({ where: { id: input.approvalId } });
  if (approval.status !== "PENDING") throw new Error("This approval has already been decided.");

  if (input.decision === "approve") {
    const decided = await db.approval.update({
      where: { id: approval.id },
      data: {
        status: "APPROVED",
        decidedAt: now,
        decidedBy: "user",
        expiresAt: new Date(now.getTime() + input.ttlHours * 3_600_000)
      }
    });
    if (approval.stepId) {
      await db.taskStep.updateMany({ where: { id: approval.stepId, status: "WAITING_APPROVAL" }, data: { status: "PENDING" } });
    }
    if (approval.taskId) {
      await db.task.updateMany({ where: { id: approval.taskId, status: "PAUSED" }, data: { status: "PENDING" } });
      await appendTaskLog(approval.taskId, null, {
        level: "info",
        type: "approval.approved",
        message: "Artifact write approved.",
        stepId: approval.stepId,
        data: { approvalId: approval.id }
      });
    }
    return decided;
  }

  const decided = await db.approval.update({
    where: { id: approval.id },
    data: { status: "REJECTED", decidedAt: now, decidedBy: "user" }
  });
  if (approval.stepId) {
    await db.taskStep.updateMany({
      where: { id: approval.stepId },
      data: { status: "FAILED", error: "Artifact write rejected." }
    });
  }
  if (approval.taskId) {
    await db.task.updateMany({
      where: { id: approval.taskId },
      data: { status: "FAILED", error: "Artifact write rejected." }
    });
    await appendTaskLog(approval.taskId, null, {
      level: "warn",
      type: "approval.rejected",
      message: "Artifact write rejected.",
      stepId: approval.stepId,
      data: { approvalId: approval.id }
    });
  }
  return decided;
}

export interface ExpireApprovalsResult {
  expiredPending: number;
  expiredApproved: number;
}

/**
 * Expires stale approvals. A pending approval that lapses fails its paused
 * task so the UI can offer Retry; an approved grant that lapses is marked
 * EXPIRED but never reactivated.
 */
export async function expireApprovals(now: Date = new Date()): Promise<ExpireApprovalsResult> {
  const stalePending = await db.approval.findMany({
    where: { status: "PENDING", expiresAt: { lt: now } },
    select: { id: true, taskId: true, stepId: true }
  });
  for (const approval of stalePending) {
    await db.approval.update({ where: { id: approval.id }, data: { status: "EXPIRED", decidedBy: "system", decidedAt: now } });
    if (approval.stepId) {
      await db.taskStep.updateMany({
        where: { id: approval.stepId, status: "WAITING_APPROVAL" },
        data: { status: "FAILED", error: "Approval expired." }
      });
    }
    if (approval.taskId) {
      await db.task.updateMany({
        where: { id: approval.taskId, status: "PAUSED" },
        data: { status: "FAILED", error: "Approval expired." }
      });
      await appendTaskLog(approval.taskId, null, {
        level: "warn",
        type: "approval.expired",
        message: "Approval expired.",
        stepId: approval.stepId,
        data: { approvalId: approval.id }
      });
    }
  }

  const staleApproved = await db.approval.updateMany({
    where: { status: "APPROVED", expiresAt: { lt: now } },
    data: { status: "EXPIRED", decidedBy: "system", decidedAt: now }
  });

  return { expiredPending: stalePending.length, expiredApproved: staleApproved.count };
}
