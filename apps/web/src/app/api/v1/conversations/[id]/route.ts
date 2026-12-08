import { db } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const conversation = await db.conversation.findUnique({
    where: { id },
    include: {
      messages: {
        where: { regenerationChildren: { none: {} } },
        orderBy: { createdAt: "asc" }
      },
      runs: { orderBy: { createdAt: "desc" }, take: 1 }
    }
  });
  if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
  return Response.json(conversation);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  const { id } = await params;
  await db.conversation.deleteMany({ where: { id } });
  return Response.json({ ok: true });
}
