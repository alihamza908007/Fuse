import { isSameOriginMutation } from "../../../../../lib/local-origin";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  try {
    await enqueueExtensionsJob(await getBoss(), { kind: "skills_discover" });
  } catch (error) {
    console.error("Skill discovery could not be queued", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "QUEUE_UNAVAILABLE", message: "Skill discovery could not be queued." } }, { status: 503 });
  }
  return Response.json({ accepted: true }, { status: 202 });
}
