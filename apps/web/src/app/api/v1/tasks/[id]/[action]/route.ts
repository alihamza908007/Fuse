import { TaskActionSchema } from "@fuse/contracts";
import { runTaskAction } from "../../../../../../lib/task-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const { id, action: rawAction } = await params;
  const action = TaskActionSchema.safeParse(rawAction);
  if (!action.success) return Response.json({ error: { code: "INVALID_ACTION", message: "Unsupported task action." } }, { status: 404 });
  return runTaskAction(request, id, action.data);
}
