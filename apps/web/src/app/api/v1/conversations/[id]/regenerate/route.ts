import { z } from "zod";
import { db } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { enqueueAgentRunFromWeb } from "../../../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RegenerateInput = z.object({ messageId: z.string().min(1).max(100) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  const { id } = await params;
  const body = RegenerateInput.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "A messageId is required." }, { status: 422 });

  const messages = await db.message.findMany({
    where: { conversationId: id },
    orderBy: { createdAt: "asc" },
    select: { id: true, role: true }
  });
  const targetIndex = messages.findIndex((message) => message.id === body.data.messageId);
  if (targetIndex < 0 || messages[targetIndex]?.role !== "ASSISTANT") {
    return Response.json({ error: "Assistant message not found in this conversation." }, { status: 404 });
  }
  const userMessage = [...messages.slice(0, targetIndex)].reverse().find((message) => message.role === "USER");
  if (!userMessage) return Response.json({ error: "No user message precedes this response." }, { status: 422 });

  const run = await db.$transaction(async (tx) => {
    const created = await tx.agentRun.create({
      data: {
        conversationId: id,
        userMessageId: userMessage.id,
        regeneratesFromId: body.data.messageId
      }
    });
    await tx.conversation.update({ where: { id }, data: { updatedAt: new Date() } });
    return created;
  });

  try {
    await enqueueAgentRunFromWeb(run.id);
    return Response.json({ run }, { status: 202 });
  } catch {
    return Response.json({ run, queueWarning: "The worker queue is unavailable. This run will be retried automatically." }, { status: 202 });
  }
}
