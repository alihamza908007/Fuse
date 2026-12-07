import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const conversations = await db.conversation.findMany({
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
    select: { id: true, title: true, pinned: true, updatedAt: true, _count: { select: { messages: true } } }
  });
  return Response.json(conversations);
}

export async function POST() {
  const conversation = await db.conversation.create({ data: {} });
  return Response.json(conversation, { status: 201 });
}
