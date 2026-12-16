import { z } from "zod";
import { db } from "@fuse/database";
import { SkillSchema } from "@fuse/contracts";
import { enqueueExtensionsJob } from "@fuse/queue";
import { getBoss } from "../../../../../lib/queue";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const skill = await db.skill.findUnique({ where: { id } });
  if (!skill) {
    return Response.json({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } }, { status: 404 });
  }
  return Response.json({ skill: SkillSchema.parse(skill) });
}

const PatchInput = z.object({ enabled: z.boolean() });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) {
    return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request denied." } }, { status: 403 });
  }
  const body = PatchInput.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: { code: "INVALID_BODY", message: "enabled must be a boolean." } }, { status: 422 });
  }
  const { id } = await params;
  const skill = await db.skill.findUnique({ where: { id }, select: { id: true, source: true } });
  if (!skill) {
    return Response.json({ error: { code: "SKILL_NOT_FOUND", message: "Skill not found." } }, { status: 404 });
  }
  if (skill.source === "EXTERNAL") {
    return Response.json({ error: { code: "SKILL_NOT_AVAILABLE", message: "External skills cannot be enabled or disabled." } }, { status: 422 });
  }
  const kind = body.data.enabled ? "skill_enable" : "skill_disable";
  await enqueueExtensionsJob(await getBoss(), { kind, skillId: id }).catch(() => undefined);
  return Response.json({ accepted: true }, { status: 202 });
}
