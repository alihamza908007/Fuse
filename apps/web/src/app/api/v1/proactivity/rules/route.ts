import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ id: z.string().min(1).max(100).optional(), name: z.string().min(1), action: z.enum(["IGNORE", "STORE", "CREATE_TASK", "RECOMMEND", "NOTIFY", "REQUEST_APPROVAL"]), match: z.unknown().optional(), params: z.unknown().optional(), priority: z.number().int(), enabled: z.boolean() }).strict();

export async function GET() {
  return Response.json(await db.automationRule.findMany({ orderBy: [{ priority: "desc" }, { createdAt: "desc" }] }));
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_AUTOMATION_RULE", message: "Rule fields are invalid." } }, { status: 422 });
  const { id, ...data } = parsed.data;
  let rule;
  if (id) {
    const existing = await db.automationRule.findUnique({ where: { id } });
    if (!existing) return Response.json({ error: { code: "NOT_FOUND", message: "Rule not found." } }, { status: 404 });
    rule = await db.automationRule.update({
      where: { id },
      data: { name: data.name, action: data.action, match: (data.match ?? null) as never, params: (data.params ?? null) as never, priority: data.priority, enabled: data.enabled }
    });
  } else {
    rule = await db.automationRule.create({
      data: { name: data.name, action: data.action, match: (data.match ?? null) as never, params: (data.params ?? null) as never, priority: data.priority, enabled: data.enabled }
    });
  }
  await recordAuditEvent({ actor: "user", action: "automation_rule_saved", targetType: "automation_rule", targetId: rule.id, metadata: { name: rule.name } }).catch(() => undefined);
  return Response.json({ rule });
}
