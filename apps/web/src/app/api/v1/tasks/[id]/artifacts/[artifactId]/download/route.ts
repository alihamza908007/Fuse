import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { resolveArtifactPath } from "@fuse/artifacts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; artifactId: string }> }) {
  const { id, artifactId } = await params;
  const artifact = await db.artifact.findFirst({ where: { id: artifactId, taskId: id, deletedAt: null } });
  if (!artifact) return Response.json({ error: { code: "ARTIFACT_NOT_FOUND", message: "Artifact not found." } }, { status: 404 });
  try {
    const filePath = await resolveArtifactPath(loadEnv().FUSE_WORKSPACE_DIR, id, artifact.relativePath);
    const content = await readFile(filePath);
    const filename = path.posix.basename(artifact.relativePath);
    return new Response(content, {
      headers: {
        "Content-Type": artifact.mimeType,
        "Content-Length": String(content.byteLength),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return Response.json({ error: { code: "ARTIFACT_UNAVAILABLE", message: "Artifact file is missing or outside its task workspace." } }, { status: 404 });
  }
}
