import { z } from "zod";
import { db } from "@fuse/database";
import { isRunActive } from "../../../../../lib/conversation-active";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.string().trim().min(1).max(200);

export async function GET(request: Request) {
  const parsed = Query.safeParse(new URL(request.url).searchParams.get("q"));
  if (!parsed.success) return Response.json({ error: "Search query must contain 1 to 200 characters." }, { status: 422 });
  const q = parsed.data;
  try {
    const conversations = await db.conversation.findMany({
      where: {
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { messages: { some: { content: { contains: q, mode: "insensitive" } } } }
        ]
      },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      take: 50,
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
    console.error("Conversation search failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "CONVERSATIONS_UNAVAILABLE", message: "Conversation search is temporarily unavailable." } }, { status: 503 });
  }
}
