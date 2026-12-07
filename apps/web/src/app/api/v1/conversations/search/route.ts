import { z } from "zod";
import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.string().trim().min(1).max(200);

export async function GET(request: Request) {
  const parsed = Query.safeParse(new URL(request.url).searchParams.get("q"));
  if (!parsed.success) return Response.json({ error: "Search query must contain 1 to 200 characters." }, { status: 422 });
  const q = parsed.data;
  const conversations = await db.conversation.findMany({
    where: {
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { messages: { some: { content: { contains: q, mode: "insensitive" } } } }
      ]
    },
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
    take: 50,
    select: { id: true, title: true, pinned: true, updatedAt: true, _count: { select: { messages: true } } }
  });
  return Response.json(conversations);
}
