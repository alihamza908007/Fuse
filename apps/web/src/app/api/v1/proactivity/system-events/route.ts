import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await db.systemEvent.findMany({ orderBy: { createdAt: "desc" } }));
}
