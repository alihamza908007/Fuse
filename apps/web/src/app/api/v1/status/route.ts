import { StatusResponseSchema } from "@fuse/contracts";
import { buildStatusResponse } from "../../../../lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(StatusResponseSchema.parse(await buildStatusResponse()));
  } catch {
    return Response.json({ error: { code: "STATUS_UNAVAILABLE", message: "System status is temporarily unavailable." } }, { status: 503 });
  }
}
