import { readFile } from "node:fs/promises";
import { db } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { resolveArtifactPath } from "@fuse/artifacts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; artifactId: string }> }
) {
  const { id, artifactId } = await params;
  const artifact = await db.artifact.findFirst({ where: { id: artifactId, taskId: id, deletedAt: null } });
  if (!artifact) {
    return Response.json({ error: { code: "ARTIFACT_NOT_FOUND", message: "Artifact not found." } }, { status: 404 });
  }
  let content: Buffer;
  try {
    const absolute = await resolveArtifactPath(loadEnv().FUSE_WORKSPACE_DIR, artifact.taskId, artifact.relativePath);
    content = await readFile(absolute);
  } catch {
    return Response.json({ error: { code: "ARTIFACT_MISSING", message: "The artifact file is missing." } }, { status: 404 });
  }
  const filename = artifact.relativePath.split("/").pop() ?? "artifact.txt";
  return new Response(new Uint8Array(content), {
    headers: {
      "Content-Type": artifact.mimeType || "application/octet-stream",
      "Content-Length": String(content.byteLength),
      "Content-Disposition": `attachment; filename="${filename.replace(/"/g, "")}"`,
      "X-Content-SHA256": artifact.sha256
    }
  });
}
