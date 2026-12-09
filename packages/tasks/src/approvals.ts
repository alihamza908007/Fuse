import * as z from "zod";
import { db, Prisma, type Prisma as PrismaTypes } from "@fuse/database";
import type { ApprovalKind } from "@fuse/database";
import { appendTaskLogInTransaction } from "./log";
import { withClaim } from "./claim";

const RequestedPathsSchema = z.array(z.string().min(1).max(500)).min(1).max(100);

type ApprovalValidityInput = { status: string; expiresAt: Date | null };

export function isApprovalValid(approval: ApprovalValidityInput, now = new Date()): boolean {
  return approval.status === "APPROVED" && (approval.expiresAt === null || approval.expiresAt > now);
}

export async function findValidApproval(taskId: string, kind: ApprovalKind, now = new Date()) {
  return db.approval.findFirst({
    where: { taskId, kind, status: "APPROVED", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: { createdAt: "desc" }
  });
}

interface ApprovalRequestInput {
  taskId: string;
  stepId: string;
  requestedPaths: string[];
  ttlHours: number;
  generation?: number;
}

async function requestInTransaction(tx: PrismaTypes.TransactionClient, input: ApprovalRequestInput) {
  const requestedPaths = RequestedPathsSchema.parse(input.requestedPaths);
  const now = new Date();
  const pending = await tx.approval.findFirst({
    where: { taskId: input.taskId, kind: "ARTIFACT_WRITE", status: "PENDING", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: { createdAt: "desc" }
  });
  if (pending) {
    const existing = z.object({ requestedPaths: z.array(z.string()).optional() }).passthrough().safeParse(pending.payload);
    const paths = [...new Set([...(existing.success ? existing.data.requestedPaths ?? [] : []), ...requestedPaths])].slice(0, 100);
    return tx.approval.update({ where: { id: pending.id }, data: { payload: { scope: "task-workspace", directory: input.taskId, requestedPaths: paths }, stepId: input.stepId } });
  }

  await tx.approval.updateMany({
    where: { taskId: input.taskId, kind: "ARTIFACT_WRITE", status: "PENDING", expiresAt: { lte: now } },
    data: { status: "EXPIRED", reason: "Approval request expired." }
  });
  const expiredGrant = await tx.approval.findFirst({
    where: { taskId: input.taskId, kind: "ARTIFACT_WRITE", status: { in: ["APPROVED", "EXPIRED"] }, expiresAt: { lte: now } },
    orderBy: { createdAt: "desc" },
    select: { id: true }
  });
  return tx.approval.create({
    data: {
      kind: "ARTIFACT_WRITE",
      status: "PENDING",
      taskId: input.taskId,
      stepId: input.stepId,
      expiresAt: new Date(now.getTime() + input.ttlHours * 60 * 60 * 1000),
      renewedFromId: expiredGrant?.id,
      payload: { scope: "task-workspace", directory: input.taskId, requestedPaths }
    }
  });
}

export async function requestArtifactApproval(input: ApprovalRequestInput) {
  if (!Number.isInteger(input.ttlHours) || input.ttlHours < 1 || input.ttlHours > 720) throw new Error("Approval TTL must be between 1 and 720 hours.");
  const createAndLog = async (tx: PrismaTypes.TransactionClient) => {
    const approval = await requestInTransaction(tx, input);
    await appendTaskLogInTransaction(tx, input.taskId, {
      level: "warn",
      type: "approval.required",
      message: "Artifact write approval is required.",
      stepId: input.stepId,
      data: { approvalId: approval.id, requestedPaths: input.requestedPaths }
    });
    return approval;
  };
  return input.generation === undefined
    ? db.$transaction(createAndLog)
    : withClaim(input.taskId, input.generation, createAndLog);
}

export async function decideApproval(input: { approvalId: string; decision: "approve" | "reject"; ttlHours: number }) {
  if (!Number.isInteger(input.ttlHours) || input.ttlHours < 1 || input.ttlHours > 720) throw new Error("Approval TTL must be between 1 and 720 hours.");
  return db.$transaction(async (tx) => {
    const approval = await tx.approval.findUnique({ where: { id: input.approvalId } });
    if (!approval || approval.status !== "PENDING") throw new Error("Approval is no longer pending.");
    const now = new Date();
    if (approval.expiresAt && approval.expiresAt <= now) throw new Error("Approval has expired.");
    const status = input.decision === "approve" ? "APPROVED" : "REJECTED";
    const updatedApproval = await tx.approval.update({
      where: { id: approval.id },
      data: {
        status,
        decidedBy: "user",
        decidedAt: now,
        expiresAt: input.decision === "approve" ? new Date(now.getTime() + input.ttlHours * 60 * 60 * 1000) : approval.expiresAt,
        reason: input.decision === "reject" ? "Artifact write was rejected." : null
      }
    });

    if (approval.taskId) {
      if (approval.stepId) {
        await tx.taskStep.updateMany({ where: { id: approval.stepId, status: "WAITING_APPROVAL" }, data: { status: input.decision === "approve" ? "PENDING" : "FAILED", error: input.decision === "reject" ? "Artifact write was rejected." : null, completedAt: input.decision === "reject" ? now : null } });
      }
      if (input.decision === "approve") {
        await tx.task.updateMany({ where: { id: approval.taskId, status: "PAUSED" }, data: { status: "PENDING", pauseRequested: false, error: null } });
      } else {
        await tx.task.updateMany({ where: { id: approval.taskId, status: { in: ["PAUSED", "PENDING"] } }, data: { status: "FAILED", error: "Artifact write was rejected.", completedAt: now } });
      }
      await appendTaskLogInTransaction(tx, approval.taskId, {
        level: input.decision === "approve" ? "info" : "error",
        type: "approval.decided",
        message: input.decision === "approve" ? "Artifact write approval granted." : "Artifact write was rejected.",
        stepId: approval.stepId,
        data: { approvalId: approval.id, decision: input.decision }
      });
    }
    await tx.auditEvent.create({ data: { actor: "user", action: "approval_decided", targetType: "approval", targetId: approval.id, metadata: { decision: input.decision } } });
    return updatedApproval;
  });
}

export async function expireApprovals(now = new Date()) {
  const expired = await db.approval.findMany({
    where: { status: { in: ["PENDING", "APPROVED"] }, expiresAt: { lte: now } },
    select: { id: true, taskId: true, stepId: true, status: true }
  });
  let count = 0;
  for (const candidate of expired) {
    const changed = await db.$transaction(async (tx) => {
      const update = await tx.approval.updateMany({ where: { id: candidate.id, status: candidate.status, expiresAt: { lte: now } }, data: { status: "EXPIRED" } });
      if (update.count !== 1) return false;
      if (candidate.status === "PENDING" && candidate.taskId) {
        if (candidate.stepId) await tx.taskStep.updateMany({ where: { id: candidate.stepId, status: "WAITING_APPROVAL" }, data: { status: "FAILED", error: "Artifact approval expired.", completedAt: now } });
        await tx.task.updateMany({ where: { id: candidate.taskId, status: { in: ["PAUSED", "PENDING"] } }, data: { status: "FAILED", error: "Artifact approval expired.", completedAt: now } });
        await appendTaskLogInTransaction(tx, candidate.taskId, { level: "error", type: "approval.expired", message: "Artifact approval expired.", stepId: candidate.stepId, data: { approvalId: candidate.id } });
      }
      await tx.auditEvent.create({ data: { actor: "system", action: "approval_expired", targetType: "approval", targetId: candidate.id, metadata: { taskId: candidate.taskId } satisfies Prisma.InputJsonObject } });
      return true;
    });
    if (changed) count += 1;
  }
  return count;
}
