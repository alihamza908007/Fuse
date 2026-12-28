import { Prisma, type ApprovedRoot, type AuditEvent, type WorkerHeartbeat } from "@prisma/client";
import { ModelRoleName as PrismaModelRoleName } from "@prisma/client";
import { type ModelRole as ContractModelRole, type ModelRoleName } from "@fuse/contracts";
import { MODEL_ROLE_REQUIRED_CAPABILITIES } from "@fuse/contracts/roles";
import { db } from "./client";

const PRISMA_MODEL_ROLES: Record<ModelRoleName, PrismaModelRoleName> = {
  primary: PrismaModelRoleName.PRIMARY,
  fast: PrismaModelRoleName.FAST,
  memory: PrismaModelRoleName.MEMORY,
  embedding: PrismaModelRoleName.EMBEDDING,
  vision: PrismaModelRoleName.VISION
};

function toContractModelRoleName(role: PrismaModelRoleName): ModelRoleName {
  return role.toLowerCase() as ModelRoleName;
}

function requiredCapabilitiesFor(role: ModelRoleName): string[] {
  return [...MODEL_ROLE_REQUIRED_CAPABILITIES[role]];
}

export async function upsertWorkerHeartbeat(workerId: string, version: string): Promise<void> {
  await db.workerHeartbeat.upsert({
    where: { workerId },
    update: { version, lastSeenAt: new Date() },
    create: { workerId, version, lastSeenAt: new Date() }
  });
}

export async function getWorkerHeartbeat(workerId: string): Promise<WorkerHeartbeat | null> {
  return db.workerHeartbeat.findUnique({ where: { workerId } });
}

export async function listModelRoles(): Promise<ContractModelRole[]> {
  const rows = await db.modelRole.findMany({ orderBy: { role: "asc" } });
  return rows.map((row) => ({
    role: toContractModelRoleName(row.role),
    modelName: row.modelName,
    enabled: row.enabled,
    requiredCapabilities: requiredCapabilitiesFor(row.role.toLowerCase() as ModelRoleName)
  }));
}

export async function saveModelRole(
  role: ModelRoleName,
  modelName: string | null,
  enabled: boolean
): Promise<ContractModelRole> {
  const prismaRole: PrismaModelRoleName = PRISMA_MODEL_ROLES[role];

  const saved = await db.modelRole.upsert({
    where: { role: prismaRole },
    update: { modelName, enabled },
    create: { role: prismaRole, modelName, enabled }
  });

  return {
    role,
    modelName: saved.modelName,
    enabled: saved.enabled,
    requiredCapabilities: requiredCapabilitiesFor(role)
  };
}

export async function listApprovedRoots(): Promise<ApprovedRoot[]> {
  return db.approvedRoot.findMany({ orderBy: { path: "asc" } });
}

export async function upsertApprovedRoot(input: {
  path: string;
  label: string;
  mode: "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE";
}): Promise<ApprovedRoot> {
  const saved = await db.approvedRoot.upsert({
    where: { path: input.path },
    update: { label: input.label, mode: input.mode },
    create: { path: input.path, label: input.label, mode: input.mode }
  });
  return saved;
}

export async function createApprovedRootWithAudit(input: {
  path: string;
  label: string;
  mode: "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE";
}): Promise<ApprovedRoot> {
  return db.$transaction(async (tx) => {
    const saved = await tx.approvedRoot.create({
      data: { path: input.path, label: input.label, mode: input.mode }
    });
    await tx.auditEvent.create({
      data: {
        actor: "user",
        action: "approved_root_created",
        targetType: "approved_root",
        targetId: saved.id,
        metadata: { path: saved.path, label: saved.label, mode: saved.mode }
      }
    });
    return saved;
  });
}

export async function recordAuditEvent(input: {
  actor: string;
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: unknown;
}): Promise<void> {
  const data: Prisma.AuditEventUncheckedCreateInput = {
    actor: input.actor,
    action: input.action,
    targetType: input.targetType
  };
  if (input.targetId !== undefined) {
    data.targetId = input.targetId;
  }
  if (input.metadata !== undefined) {
    data.metadata = input.metadata as Prisma.InputJsonValue;
  }
  await db.auditEvent.create({ data });
}

export async function listRecentAuditEvents(limit: number): Promise<AuditEvent[]> {
  return db.auditEvent.findMany({
    orderBy: { createdAt: "desc" },
    take: limit
  });
}
