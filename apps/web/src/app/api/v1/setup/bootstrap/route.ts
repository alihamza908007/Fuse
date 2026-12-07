import { z } from "zod";
import { checkDatabase, recordAuditEvent, upsertApprovedRoot } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { ensureMemoryDirectory, ensureWorkspaceDirectory } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const Input = z.object({ target: z.enum(["memory", "workspace"]) });

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_TARGET", message: "Choose the memory or workspace directory." } }, { status: 422 });
  const database = await checkDatabase();
  if (database.status !== "ok") return Response.json({ error: { code: "DATABASE_UNAVAILABLE", message: "Start the FUSE database before initializing directories." } }, { status: 503 });
  const env = loadEnv();
  try {
    if (input.data.target === "memory") {
      const result = await ensureMemoryDirectory(env.FUSE_MEMORY_DIR);
      await upsertApprovedRoot({ path: result.root, label: "FUSE Memory", mode: "READ_WRITE" });
      await recordAuditEvent({ actor: "user", action: "memory_directory_initialized", targetType: "memory_root", metadata: { createdCount: result.created.length, existingCount: result.existing.length } });
      return Response.json({ target: "memory", root: result.root, created: result.created, existing: result.existing });
    }
    const result = await ensureWorkspaceDirectory(env.FUSE_WORKSPACE_DIR);
    await upsertApprovedRoot({ path: result.root, label: "FUSE Workspace", mode: "ARTIFACT_WRITE" });
    await recordAuditEvent({ actor: "user", action: "workspace_directory_initialized", targetType: "workspace_root", metadata: { created: result.created } });
    return Response.json({ target: "workspace", root: result.root, created: result.created ? ["."] : [], existing: result.created ? [] : ["."] });
  } catch {
    return Response.json({ error: { code: "BOOTSTRAP_FAILED", message: "Could not initialize the selected directory." } }, { status: 500 });
  }
}
