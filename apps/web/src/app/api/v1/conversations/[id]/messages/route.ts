import { z } from "zod";
import { db } from "@fuse/database";
import { enqueueAgentRun } from "@fuse/queue";
import { isSameOriginMutation } from "../../../../../../lib/local-origin";
import { selectEnabledSkillSlugs } from "../../../../../../lib/requested-skills";
import { getBoss } from "../../../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MessageInput = z.object({
  content: z.string().trim().min(1).max(20_000),
  skills: z.array(z.string().trim().min(1).max(64)).max(10).optional()
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Cross-origin request denied." }, { status: 403 });
  const { id } = await params;
  const body = MessageInput.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Message must contain between 1 and 20,000 characters." }, { status: 422 });
  const exists = await db.conversation.findUnique({ where: { id }, select: { id: true, title: true, _count: { select: { messages: true } } } });
  if (!exists) return Response.json({ error: "Conversation not found." }, { status: 404 });
  const requested = await selectEnabledSkillSlugs(body.data.skills ?? []);
  const result = await db.$transaction(async (tx) => {
    const userMessage = await tx.message.create({ data: { conversationId: id, role: "USER", content: body.data.content } });
    const run = await tx.agentRun.create({ data: { conversationId: id, userMessageId: userMessage.id, requestedSkills: requested.selected } });
    if (requested.ignored.length > 0) {
      await tx.agentRun.update({ where: { id: run.id }, data: { eventSequence: 1 } });
      await tx.agentRunEvent.create({
        data: { runId: run.id, sequence: 1, type: "skill.selection_ignored", data: { slugs: requested.ignored } }
      });
    }
    await tx.conversation.update({ where: { id }, data: { title: exists._count.messages === 0 ? body.data.content.slice(0, 72) : exists.title, updatedAt: new Date() } });
    return { userMessage, run };
  });
  await enqueueAgentRun(await getBoss(), result.run.id).catch(() => undefined);
  return Response.json(result, { status: 202 });
}
