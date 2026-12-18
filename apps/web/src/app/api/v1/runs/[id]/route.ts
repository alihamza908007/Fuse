import { db } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const run = await db.agentRun.findUnique({
    where: { id },
    include: {
      conversation: {
        include: {
          messages: {
            where: { regenerationChildren: { none: {} } },
            orderBy: { createdAt: "asc" }
          }
        }
      }
    }
  });
  if (!run) return Response.json({ error: "Run not found." }, { status: 404 });
  return Response.json({ id: run.id, status: run.status.toLowerCase(), error: run.error, messages: run.conversation.messages });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  const { id } = await params;
  const queued = await db.agentRun.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "CANCELLED", cancelRequested: true, completedAt: new Date() }
  });
  if (queued.count > 0) return Response.json({ ok: true });
  const running = await db.agentRun.updateMany({
    where: { id, status: "RUNNING" },
    data: { cancelRequested: true }
  });
  return Response.json({ ok: running.count > 0 });
}
