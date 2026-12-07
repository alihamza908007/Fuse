import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { restoreMemoryVersion } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const relativePath = z.string().min(1).max(500).safeParse(new URL(request.url).searchParams.get("path"));
  if (!relativePath.success) return Response.json({ error: { code: "PATH_REQUIRED", message: "A memory file path is required." } }, { status: 422 });
  const versions = await db.memoryVersion.findMany({ where: { document: { relativePath: relativePath.data } }, orderBy: { version: "desc" } });
  return Response.json(versions);
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = z.object({ path: z.string().min(1).max(500), versionId: z.string().min(1) }).safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_RESTORE", message: "Provide a memory path and version ID." } }, { status: 422 });
  try {
    await restoreMemoryVersion(loadEnv().FUSE_MEMORY_DIR, input.data.path, input.data.versionId);
    await recordAuditEvent({ actor: "user", action: "memory_version_restored", targetType: "memory_document", targetId: input.data.path, metadata: { versionId: input.data.versionId } });
    return Response.json({ ok: true });
  } catch (error) { return Response.json({ error: { code: "RESTORE_FAILED", message: error instanceof Error ? error.message : "Could not restore memory version." } }, { status: 422 }); }
}
