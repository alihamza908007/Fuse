import { z } from "zod";
import { db } from "@fuse/database";
import { conversationGroupNameSchema, prismaErrorCode } from "../../../../../lib/conversation-groups";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ name: conversationGroupNameSchema }).strict();

class GroupNotFoundError extends Error {}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const { id } = await params;
  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return Response.json(
      { error: { code: "INVALID_GROUP", message: "Group name must be between 1 and 60 characters." } },
      { status: 422 }
    );
  }

  try {
    const group = await db.conversationGroup.update({
      where: { id },
      data: { name: input.data.name },
      select: { id: true, name: true, updatedAt: true }
    });
    return Response.json(group);
  } catch (error) {
    const code = prismaErrorCode(error);
    if (code === "P2025") {
      return Response.json(
        { error: { code: "GROUP_NOT_FOUND", message: "Group not found." } },
        { status: 404 }
      );
    }
    if (code === "P2002") {
      return Response.json(
        { error: { code: "GROUP_EXISTS", message: "A group with this name already exists." } },
        { status: 409 }
      );
    }
    console.error("Conversation group update failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "GROUP_SAVE_FAILED", message: "Could not save the group." } },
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
    const ungroupedCount = await db.$transaction(async (tx) => {
      const group = await tx.conversationGroup.findUnique({ where: { id }, select: { id: true } });
      if (!group) throw new GroupNotFoundError();
      const moved = await tx.conversation.updateMany({
        where: { groupId: id },
        data: { groupId: null }
      });
      await tx.conversationGroup.delete({ where: { id } });
      return moved.count;
    });
    return Response.json({ ok: true, ungroupedCount });
  } catch (error) {
    if (error instanceof GroupNotFoundError) {
      return Response.json(
        { error: { code: "GROUP_NOT_FOUND", message: "Group not found." } },
        { status: 404 }
      );
    }
    console.error("Conversation group delete failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "GROUP_DELETE_FAILED", message: "Could not delete the group." } },
      { status: 503 }
    );
  }
}
