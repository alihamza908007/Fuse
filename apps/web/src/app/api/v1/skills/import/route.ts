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
  let skill;
  try {
    skill = await db.skill.findUnique({ where: { id: body.data.skillId }, select: { id: true, source: true, bundleHash: true } });
  } catch (error) {
    console.error("Skill import lookup failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "SKILLS_UNAVAILABLE", message: "Skills are temporarily unavailable." } }, { status: 503 });
  }
  if (!skill) {
    return Response.json({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } }, { status: 404 });
  }
  if (skill.source !== "EXTERNAL") {
    return Response.json({ error: { code: "SKILL_NOT_AVAILABLE", message: "Only external skills can be imported." } }, { status: 422 });
  }
  if (skill.bundleHash !== body.data.bundleHash) {
    return Response.json({ error: { code: "SKILL_CHANGED", message: "Skill source changed since inspection." } }, { status: 409 });
  }
  try {
    await enqueueExtensionsJob(await getBoss(), { kind: "skill_import", skillId: body.data.skillId, bundleHash: body.data.bundleHash });
  } catch (error) {
    console.error("Skill import could not be queued", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "QUEUE_UNAVAILABLE", message: "Skill import could not be queued." } }, { status: 503 });
  }
  return Response.json({ accepted: true }, { status: 202 });
}
