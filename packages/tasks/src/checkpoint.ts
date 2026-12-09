import { Prisma, db, type Prisma as PrismaTypes } from "@fuse/database";
import { withClaim } from "./claim";

async function insertCheckpoint(tx: PrismaTypes.TransactionClient, taskId: string, stepId: string | null, state: unknown) {
  const task = await tx.task.update({ where: { id: taskId }, data: { checkpointSequence: { increment: 1 } }, select: { checkpointSequence: true } });
  return tx.taskCheckpoint.create({
    data: {
      taskId,
      sequence: task.checkpointSequence,
      stepId,
      state: state as Prisma.InputJsonValue
    }
  });
}

export async function writeTaskCheckpoint(taskId: string, generation: number, stepId: string | null, state: unknown) {
  return withClaim(taskId, generation, (tx) => insertCheckpoint(tx, taskId, stepId, state));
}

export async function writeTaskCheckpointInTransaction(tx: PrismaTypes.TransactionClient, taskId: string, stepId: string | null, state: unknown) {
  return insertCheckpoint(tx, taskId, stepId, state);
}

export async function loadResumeState(taskId: string) {
  const task = await db.task.findUnique({
    where: { id: taskId },
    include: { steps: { orderBy: { ordinal: "asc" } }, checkpoints: { orderBy: { sequence: "desc" }, take: 1 } }
  });
  if (!task) return null;
  const completedStepIds = task.steps.filter((step) => step.status === "COMPLETED").map((step) => step.id);
  const nextStep = task.steps.find((step) => step.status !== "COMPLETED");
  return { task, completedStepIds, cursorOrdinal: nextStep?.ordinal ?? null, checkpoint: task.checkpoints[0] ?? null };
}
