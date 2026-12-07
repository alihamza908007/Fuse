import { z } from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { createMemoryProposal } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const Input = z.object({ operation: z.enum(["CREATE", "UPDATE", "ARCHIVE"]), targetPath: z.string().min(1).max(500), proposedContent: z.string().max(1_000_000).optional(), rationale: z.string().min(1).max(5_000), evidence: z.unknown(), confidence: z.number().min(0).max(1), importance: z.number().min(0).max(1).optional(), sensitivity: z.enum(["NORMAL", "PRIVATE", "SECRET"]).optional(), sourceRunId: z.string().optional() });

export async function GET() {
  return Response.json(await db.memoryProposal.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "desc" } }));
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_PROPOSAL", message: "Memory proposal fields are invalid." } }, { status: 422 });
  try {
    const proposal = await createMemoryProposal(input.data);
    await recordAuditEvent({ actor: "agent", action: "memory_proposal_created", targetType: "memory_proposal", targetId: proposal.id, metadata: { operation: proposal.operation, targetPath: proposal.targetPath } });
    return Response.json(proposal, { status: 201 });
  } catch (error) { return Response.json({ error: { code: "PROPOSAL_CREATE_FAILED", message: error instanceof Error ? error.message : "Could not create proposal." } }, { status: 422 }); }
}
