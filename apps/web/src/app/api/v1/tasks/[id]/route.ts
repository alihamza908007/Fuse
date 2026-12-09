import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const task = await db.task.findUnique({
    where: { id },
    include: {
      conversation: { select: { id: true, title: true } },
      steps: { orderBy: { ordinal: "asc" } },
      checkpoints: { orderBy: { sequence: "desc" }, take: 100 },
      logs: { orderBy: { sequence: "desc" }, take: 100 },
      artifacts: { where: { deletedAt: null }, orderBy: { createdAt: "desc" } },
      approvals: { where: { status: "PENDING" }, orderBy: { createdAt: "desc" } }
    }
  });
  if (!task) return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });
  return Response.json({
    ...task,
    completedSteps: task.steps.filter((step) => step.status === "COMPLETED").length,
    totalSteps: task.steps.length,
    checkpoints: task.checkpoints.reverse(),
    logs: task.logs.reverse()
  });
}
