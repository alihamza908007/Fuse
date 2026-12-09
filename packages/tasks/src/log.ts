import { db, Prisma, type Prisma as PrismaTypes } from "@fuse/database";
import { StaleClaimError } from "@fuse/agent";
import { withClaim } from "./claim";

export interface TaskLogInput {
  stepId?: string | null;
  level: "info" | "warn" | "error";
  type: string;
  message: string;
  data?: unknown;
}

async function insertLog(tx: PrismaTypes.TransactionClient, taskId: string, entry: TaskLogInput) {
  const task = await tx.task.update({ where: { id: taskId }, data: { logSequence: { increment: 1 } }, select: { logSequence: true } });
  return tx.taskLog.create({
    data: {
      taskId,
      sequence: task.logSequence,
      stepId: entry.stepId ?? null,
      level: entry.level,
      type: entry.type,
      message: entry.message,
      ...(entry.data === undefined ? {} : { data: entry.data as Prisma.InputJsonValue })
    }
  });
}

export async function appendTaskLog(taskId: string, generation: number | null, entry: TaskLogInput) {
  if (generation === null) return db.$transaction((tx) => insertLog(tx, taskId, entry));
  return withClaim(taskId, generation, (tx) => insertLog(tx, taskId, entry));
}

export async function appendTaskLogInTransaction(tx: PrismaTypes.TransactionClient, taskId: string, entry: TaskLogInput) {
  try {
    return await insertLog(tx, taskId, entry);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") throw new StaleClaimError();
    throw error;
  }
}
