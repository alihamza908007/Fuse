import { z } from "zod";
import { db } from "@fuse/database";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ImportInput = z.object({ skillId: z.string().min(1), bundleHash: z.string().min(1) });

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const body = ImportInput.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "skillId and bundleHash are required." } }, { status: 422 });
  }
  const skill = await db.skill.findUnique({ where: { id: body.data.skillId }, select: { id: true, source: true, bundleHash: true } });
  if (!skill) {
    return Response.json({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } }, { status: 404 });
  }
  if (skill.source === "IMPORTED") {
    return Response.json({ error: { code: "SKILL_NOT_AVAILABLE", message: "Imported skills cannot be imported again." } }, { status: 422 });
  }
  if (skill.bundleHash !== body.data.bundleHash) {
    return Response.json({ error: { code: "SKILL_CHANGED", message: "Skill source changed since inspection." } }, { status: 409 });
  }
  await enqueueExtensionsJob(await getBoss(), { kind: "skill_import", skillId: body.data.skillId, bundleHash: body.data.bundleHash }).catch(() => undefined);
  return Response.json({ accepted: true }, { status: 202 });
}
