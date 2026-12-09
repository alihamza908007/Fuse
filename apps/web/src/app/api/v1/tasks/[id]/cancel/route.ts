import { runTaskAction } from "../../../../../../lib/task-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return runTaskAction(request, id, "cancel");
}
