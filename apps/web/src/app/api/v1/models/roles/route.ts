import { z } from "zod";
import { listModelRoles, recordAuditEvent, saveModelRole } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { ModelRoleNameSchema } from "@fuse/contracts";
import { supportsRoleCapabilities } from "@fuse/contracts/roles";
import { OllamaClient } from "@fuse/ollama";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RoleInput = z.object({
  role: ModelRoleNameSchema,
  modelName: z.string().min(1).nullable(),
  enabled: z.boolean()
}).strict();
const Input = z
  .object({ roles: z.array(RoleInput).min(1).max(5) })
  .strict()
  .refine((value) => new Set(value.roles.map((item) => item.role)).size === value.roles.length);

export async function GET() {
  try { return Response.json(await listModelRoles()); }
  catch { return Response.json({ error: { code: "DATABASE_UNAVAILABLE", message: "Model roles are unavailable until the database is ready." } }, { status: 503 }); }
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_ROLES", message: "Invalid role assignment." } }, { status: 422 });
  try {
    const client = new OllamaClient({ baseUrl: loadEnv().OLLAMA_BASE_URL });
    const models = await client.listModels();
    for (const item of input.data.roles) {
      if (!item.enabled || item.modelName === null) continue;
      const model = models.find((candidate) => candidate.name === item.modelName);
      if (!model || !supportsRoleCapabilities(item.role, model.capabilities)) {
        return Response.json({ error: { code: "MODEL_CAPABILITY_MISMATCH", message: `Selected model does not satisfy the ${item.role} role capabilities.` } }, { status: 422 });
      }
    }
    const saved = await Promise.all(input.data.roles.map((item) => saveModelRole(item.role, item.modelName, item.enabled)));
    await recordAuditEvent({ actor: "user", action: "model_roles_updated", targetType: "model_role", metadata: { roles: saved.map(({ role, modelName, enabled }) => ({ role, modelName, enabled })) } });
    return Response.json(saved);
  } catch {
    return Response.json({ error: { code: "ROLE_SAVE_FAILED", message: "Could not save model roles." } }, { status: 503 });
  }
}
