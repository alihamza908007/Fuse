import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await db.memoryConflict.findMany({ where: { status: "OPEN" }, orderBy: { createdAt: "desc" } }));
}
