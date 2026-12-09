import { z } from "zod";
import { loadEnv } from "@fuse/config";
import { recordAuditEvent } from "@fuse/database";
import { reviewMemoryProposal } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const body = z.object({ action: z.enum(["approve", "reject"]) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: { code: "INVALID_REVIEW", message: "Choose approve or reject." } }, { status: 422 });
  const { id } = await params;
  try {
    const result = await reviewMemoryProposal(loadEnv().FUSE_MEMORY_DIR, id, body.data.action);
    await recordAuditEvent({ actor: "user", action: `memory_proposal_${body.data.action === "approve" ? "approved" : "rejected"}`, targetType: "memory_proposal", targetId: id, metadata: { dreamRunId: result.dreamRunId ?? null } });
    return Response.json(result);
  } catch (error) { return Response.json({ error: { code: "PROPOSAL_REVIEW_FAILED", message: error instanceof Error ? error.message : "Could not review memory proposal." } }, { status: 422 }); }
}
