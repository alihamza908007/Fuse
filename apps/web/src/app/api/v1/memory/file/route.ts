import { z } from "zod";
import { loadEnv } from "@fuse/config";
import { readMemoryFile, writeMemoryFileVersioned, parseMemoryMarkdown } from "@fuse/memory";
import { recordAuditEvent } from "@fuse/database";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const FileInput = z.object({ path: z.string().min(1).max(500), content: z.string().max(1_000_000), reason: z.string().max(500).optional() });

export async function GET(request: Request) {
  const relativePath = new URL(request.url).searchParams.get("path");
  if (!relativePath) return Response.json({ error: { code: "PATH_REQUIRED", message: "A memory file path is required." } }, { status: 422 });
  try {
    const file = await readMemoryFile(loadEnv().FUSE_MEMORY_DIR, relativePath);
    return Response.json({ path: relativePath, ...file });
  } catch { return Response.json({ error: { code: "MEMORY_FILE_NOT_FOUND", message: "Memory file was not found or is outside the memory directory." } }, { status: 404 }); }
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = FileInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_MEMORY_FILE", message: "Provide a Markdown path and content within the size limit." } }, { status: 422 });
  try {
    const root = loadEnv().FUSE_MEMORY_DIR;
    parseMemoryMarkdown(input.data.path, input.data.content);
    const written = await writeMemoryFileVersioned({ root, relativePath: input.data.path, content: input.data.content, actor: "user", reason: input.data.reason ?? "edited in Memory Explorer" });
    await recordAuditEvent({ actor: "user", action: "memory_file_written", targetType: "memory_document", targetId: input.data.path, metadata: { version: written.version } });
    return Response.json(written);
  } catch (error) {
    return Response.json({ error: { code: "MEMORY_WRITE_FAILED", message: error instanceof Error ? error.message : "Could not write memory file." } }, { status: 422 });
  }
}
