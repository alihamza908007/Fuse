import { db, type Prisma } from "@fuse/database";
import { withClaim } from "./claim";

/** Compact resume marker written after each step transition. */
export async function writeTaskCheckpoint(
  taskId: string,
  generation: number,
  stepId: string | null,
  state: Prisma.InputJsonValue
): Promise<number> {
  return withClaim(taskId, generation, async (tx) => {
    const updated = await tx.task.update({
      where: { id: taskId },
      data: { checkpointSequence: { increment: 1 } },
      select: { checkpointSequence: true }
    });
    await tx.taskCheckpoint.create({
      data: { taskId, sequence: updated.checkpointSequence, stepId, state }
    });
    return updated.checkpointSequence;
  });
}

export interface ResumeState {
  taskId: string;
  status: string;
  lastCheckpoint: { sequence: number; stepId: string | null; state: unknown } | null;
  steps: Array<{ id: string; ordinal: number; status: string; output: string | null }>;
}

export async function loadResumeState(taskId: string): Promise<ResumeState | null> {
  const task = await db.task.findUnique({
    where: { id: taskId },
    include: {
      steps: { orderBy: { ordinal: "asc" }, select: { id: true, ordinal: true, status: true, output: true } },
      checkpoints: { orderBy: { sequence: "desc" }, take: 1 }
    }
  });
  if (!task) return null;
  const latest = task.checkpoints[0];
  return {
    taskId: task.id,
    status: task.status,
    steps: task.steps,
    lastCheckpoint: latest ? { sequence: latest.sequence, stepId: latest.stepId, state: latest.state } : null
  };
}
