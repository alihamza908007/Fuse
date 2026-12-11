import { z } from "zod";
import { db } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ id: z.string().min(1).max(100), read: z.boolean() }).strict();

export async function GET() {
  return Response.json(await db.proactivityNotification.findMany({ orderBy: { createdAt: "desc" } }));
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_NOTIFICATION", message: "Notification fields are invalid." } }, { status: 422 });
  try {
    const notification = await db.proactivityNotification.update({ where: { id: parsed.data.id }, data: { read: parsed.data.read } });
    return Response.json({ notification });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2025") {
      return Response.json({ error: { code: "NOT_FOUND", message: "Notification not found." } }, { status: 404 });
    }
    throw error;
  }
}
