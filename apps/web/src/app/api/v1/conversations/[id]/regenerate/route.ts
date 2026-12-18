import { z } from "zod";
import { db } from "@fuse/database";
import { enqueueAgentRun } from "@fuse/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { selectEnabledSkillSlugs } from "../../../../../../lib/requested-skills";
import { getBoss } from "../../../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RegenerateInput = z.object({ messageId: z.string().min(1).max(100), skills: z.array(z.string().trim().min(1).max(64)).max(10).optional() });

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

  const requested = await selectEnabledSkillSlugs(body.data.skills ?? []);
  const run = await db.$transaction(async (tx) => {
    const created = await tx.agentRun.create({
      data: {
        conversationId: id,
        userMessageId: userMessage.id,
        requestedSkills: requested.selected,
        regeneratesFromId: body.data.messageId
      }
    });
    if (requested.ignored.length > 0) {
      await tx.agentRun.update({ where: { id: created.id }, data: { eventSequence: 1 } });
      await tx.agentRunEvent.create({
        data: { runId: created.id, sequence: 1, type: "skill.selection_ignored", data: { slugs: requested.ignored } }
      });
    }
    await tx.conversation.update({ where: { id }, data: { updatedAt: new Date() } });
    return created;
  });

  await enqueueAgentRun(await getBoss(), run.id).catch(() => undefined);
  return Response.json({ run }, { status: 202 });
}
