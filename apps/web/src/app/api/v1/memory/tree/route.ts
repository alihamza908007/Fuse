import { loadEnv } from "@fuse/config";
import { listMemoryFiles } from "@fuse/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return Response.json(await listMemoryFiles(loadEnv().FUSE_MEMORY_DIR)); }
  catch { return Response.json({ error: { code: "MEMORY_UNAVAILABLE", message: "Memory directory is not initialized or cannot be read." } }, { status: 404 }); }
}
