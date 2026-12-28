import { z } from "zod";
import { db } from "@fuse/database";
import { isRunActive } from "../../../../../lib/conversation-active";
import { prismaErrorCode } from "../../../../../lib/conversation-groups";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchInput = z
  .object({
    groupId: z.string().min(1).max(100).nullable()
  })
  .strict();

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const conversation = await db.conversation.findUnique({
      where: { id },
      include: {
        messages: {
          where: { regenerationChildren: { none: {} } },
          orderBy: { createdAt: "asc" }
        },
        runs: { orderBy: { createdAt: "desc" }, take: 1 }
      }
    });
    if (!conversation) return Response.json({ error: "Conversation not found." }, { status: 404 });
    return Response.json({
      ...conversation,
      active: isRunActive(conversation.runs[0])
    });
  } catch (error) {
    console.error("Conversation load failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: { code: "CONVERSATION_UNAVAILABLE", message: "This conversation is temporarily unavailable." } }, { status: 503 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const { id } = await params;
  const input = PatchInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return Response.json(
      { error: { code: "INVALID_CONVERSATION", message: "Invalid conversation update." } },
      { status: 422 }
    );
  }

  try {
    const conversation = await db.conversation.findUnique({ where: { id }, select: { id: true } });
    if (!conversation) {
      return Response.json(
        { error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } },
        { status: 404 }
      );
    }

    if (input.data.groupId !== null) {
      const group = await db.conversationGroup.findUnique({
        where: { id: input.data.groupId },
        select: { id: true }
      });
      if (!group) {
        return Response.json(
          { error: { code: "GROUP_NOT_FOUND", message: "Group not found." } },
          { status: 404 }
        );
      }
    }

    const updated = await db.conversation.update({
      where: { id },
      data: { groupId: input.data.groupId },
      select: { id: true, groupId: true }
    });
    return Response.json(updated);
  } catch (error) {
    const code = prismaErrorCode(error);
    if (code === "P2003") {
      return Response.json(
        { error: { code: "GROUP_NOT_FOUND", message: "Group not found." } },
        { status: 404 }
      );
    }
    if (code === "P2025") {
      return Response.json(
        { error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } },
        { status: 404 }
      );
    }
    console.error("Conversation update failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "CONVERSATION_UPDATE_FAILED", message: "Could not update this conversation." } },
      { status: 503 }
    );
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const { id } = await params;
  try {
    const conversation = await db.conversation.findUnique({
      where: { id },
      select: {
        id: true,
        runs: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true, heartbeatAt: true }
        }
      }
    });
    if (!conversation) {
      return Response.json(
        { error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } },
        { status: 404 }
      );
    }
    if (isRunActive(conversation.runs[0])) {
      return Response.json(
        {
          error: {
            code: "CONVERSATION_ACTIVE",
            message: "Stop the active run before deleting this conversation."
          }
        },
        { status: 409 }
      );
    }
    await db.conversation.deleteMany({ where: { id } });
    return Response.json({ ok: true });
  } catch (error) {
    console.error("Conversation delete failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "CONVERSATION_DELETE_FAILED", message: "Could not delete this conversation." } },
      { status: 503 }
    );
  }
}
