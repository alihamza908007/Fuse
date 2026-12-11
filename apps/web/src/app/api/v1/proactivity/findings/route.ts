import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const state = new URL(request.url).searchParams.get("state");
  const where = state === "OPEN" || state === "RESOLVED" ? { state: state as "OPEN" | "RESOLVED" } : {};
  return Response.json(await db.proactivityFinding.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 }));
}
