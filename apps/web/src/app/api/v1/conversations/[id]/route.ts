import { db } from "@fuse/database";
import { isRunActive } from "../../../../../lib/conversation-active";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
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
    return Response.json({
      ...conversation,
      active: isRunActive(conversation.runs[0])
    });
  } catch (error) {
    console.error("Conversation load failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "CONVERSATION_UNAVAILABLE", message: "This conversation is temporarily unavailable." } }, { status: 503 });
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  const { id } = await params;
  await db.conversation.deleteMany({ where: { id } });
  return Response.json({ ok: true });
}
