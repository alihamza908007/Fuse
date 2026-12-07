import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const conversation = await db.conversation.findUnique({
    where: { id },
    include: { messages: { orderBy: { createdAt: "asc" } }, runs: { orderBy: { createdAt: "desc" }, take: 1 } }
  });
  if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
  return Response.json(conversation);
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await db.conversation.deleteMany({ where: { id } });
  return Response.json({ ok: true });
}
