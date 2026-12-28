import { db } from "@fuse/database";
import { isRunActive } from "../../../../lib/conversation-active";
import { isSameOriginMutation } from "../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const conversations = await db.conversation.findMany({
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      select: {
        id: true,
        title: true,
        pinned: true,
        groupId: true,
        updatedAt: true,
        _count: { select: { messages: true } },
        runs: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, heartbeatAt: true } }
      }
    });
    return Response.json(conversations.map(({ runs, ...conversation }) => ({ ...conversation, active: isRunActive(runs[0]) })));
  } catch (error) {
    console.error("Conversation list failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "CONVERSATIONS_UNAVAILABLE", message: "Conversations are temporarily unavailable." } }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  try {
    const conversation = await db.conversation.create({ data: {} });
    return Response.json(conversation, { status: 201 });
  } catch (error) {
    console.error("Conversation creation failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "CONVERSATION_CREATE_FAILED", message: "Could not create a conversation." } }, { status: 503 });
  }
}
