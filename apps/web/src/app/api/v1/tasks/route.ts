import { CreateTaskInputSchema, ListTasksQuerySchema } from "@fuse/contracts";
import { isSameOriginMutation } from "../../../../lib/local-origin";
import { createTask, listTasks, serviceErrorResponse, taskRuntimeDeps } from "../../../../lib/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = ListTasksQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) {
    return Response.json({ error: { code: "INVALID_QUERY", message: "Invalid task filters." } }, { status: 422 });
  }
  const result = await listTasks(parsed.data);
  return Response.json(result);
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const body = CreateTaskInputSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_TASK", message: "A task needs an instruction of 1–20,000 characters." } }, { status: 422 });
  }
  try {
    const task = await createTask(body.data, await taskRuntimeDeps());
    return Response.json({ task }, { status: 201 });
  } catch (error) {
    return serviceErrorResponse(error);
  }
}
