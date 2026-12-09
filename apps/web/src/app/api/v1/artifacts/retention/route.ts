import { z } from "zod";
import { deleteExpiredArtifacts, planArtifactCleanup } from "@fuse/artifacts";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ConfirmSchema = z.object({ confirm: z.literal(true) });

export async function GET() {
  const preview = await planArtifactCleanup();
  return Response.json(preview);
}

export async function DELETE(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const body = ConfirmSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "CONFIRM_REQUIRED", message: "Cleanup requires { confirm: true }." } }, { status: 422 });
  }
  const result = await deleteExpiredArtifacts({ confirm: true });
  return Response.json(result);
}
