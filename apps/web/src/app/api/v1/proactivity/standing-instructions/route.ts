import { z } from "zod";
import { recordAuditEvent } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { mirrorStandingInstructions, readMemoryFile, writeMemoryFile } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ content: z.string().min(1) }).strict();

export async function GET() {
  try {
    const { content } = await readMemoryFile(loadEnv().FUSE_MEMORY_DIR, "instructions/standing-instructions.md");
    return Response.json({ content });
  } catch {
    return Response.json({ content: null });
  }
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_STANDING_INSTRUCTIONS", message: "Standing instructions content is required." } }, { status: 422 });
  const root = loadEnv().FUSE_MEMORY_DIR;
  await writeMemoryFile(root, "instructions/standing-instructions.md", parsed.data.content);
  await mirrorStandingInstructions(root);
  await recordAuditEvent({ actor: "user", action: "standing_instructions_updated", targetType: "standing_instruction", targetId: "instructions/standing-instructions.md", metadata: { path: "instructions/standing-instructions.md" } }).catch(() => undefined);
  return Response.json({ content: parsed.data.content });
}
