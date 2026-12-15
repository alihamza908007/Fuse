import { isSameOriginMutation } from "../../../../../lib/local-origin";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  await enqueueExtensionsJob(await getBoss(), { kind: "skills_discover" });
  return Response.json({ accepted: true }, { status: 202 });
}
