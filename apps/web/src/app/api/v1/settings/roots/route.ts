import { z } from "zod";
import { listApprovedRoots, recordAuditEvent, upsertApprovedRoot } from "@fuse/database";
import { ApprovedRootError, resolveApprovedRootPath } from "../../../../../lib/approved-roots";
import { isSameOriginMutation } from "../../../../../lib/local-origin";
import { buildApprovedRoots } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z
  .object({
    path: z.string().trim().min(1).max(4096),
    label: z.string().trim().min(1).max(80),
    mode: z.enum(["READ_ONLY", "READ_WRITE", "ARTIFACT_WRITE"])
  })
  .strict();

export async function GET() {
  try {
    return Response.json(await buildApprovedRoots());
  } catch {
    return Response.json(
      { error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." } },
      { status: 503 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return Response.json(
      { error: { code: "INVALID_ROOT", message: "Provide a path, a label up to 80 characters and a valid mode." } },
      { status: 422 }
    );
  }

  let canonicalPath: string;
  try {
    canonicalPath = await resolveApprovedRootPath(input.data.path);
  } catch (cause) {
    if (cause instanceof ApprovedRootError) {
      return Response.json({ error: { code: cause.code, message: cause.message } }, { status: 422 });
    }
    return Response.json(
      { error: { code: "INVALID_ROOT_PATH", message: "The directory could not be validated." } },
      { status: 422 }
    );
  }

  try {
    const roots = await listApprovedRoots();
    if (roots.some((root) => root.path === canonicalPath)) {
      return Response.json(
        { error: { code: "ROOT_EXISTS", message: "An approved root already exists for that directory." } },
        { status: 409 }
      );
    }
    const saved = await upsertApprovedRoot({
      path: canonicalPath,
      label: input.data.label,
      mode: input.data.mode
    });
    await recordAuditEvent({
      actor: "user",
      action: "approved_root_created",
      targetType: "approved_root",
      targetId: saved.id,
      metadata: { path: saved.path, label: saved.label, mode: saved.mode }
    });
    return Response.json(
      {
        id: saved.id,
        path: saved.path,
        label: saved.label,
        mode: saved.mode,
        updatedAt: saved.updatedAt.toISOString()
      },
      { status: 201 }
    );
  } catch {
    return Response.json(
      { error: { code: "ROOT_SAVE_FAILED", message: "Could not save the approved root." } },
      { status: 503 }
    );
  }
}
