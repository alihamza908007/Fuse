import { z } from "zod";
import { db } from "@fuse/database";
import { conversationGroupNameSchema, prismaErrorCode } from "../../../../lib/conversation-groups";
import { isSameOriginMutation } from "../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({ name: conversationGroupNameSchema }).strict();

export async function GET() {
  try {
    const groups = await db.conversationGroup.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        updatedAt: true,
        _count: { select: { conversations: true } }
      }
    });
    return Response.json(
      groups.map(({ _count, ...group }) => ({
        ...group,
        conversationCount: _count.conversations
      }))
    );
  } catch (error) {
    console.error("Conversation group list failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "GROUP_LIST_FAILED", message: "Groups are temporarily unavailable." } },
      { status: 503 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return Response.json(
      { error: { code: "INVALID_GROUP", message: "Group name must be between 1 and 60 characters." } },
      { status: 422 }
    );
  }

  try {
    const group = await db.conversationGroup.create({
      data: { name: input.data.name },
      select: { id: true, name: true, updatedAt: true }
    });
    return Response.json(group, { status: 201 });
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") {
      return Response.json(
        { error: { code: "GROUP_EXISTS", message: "A group with this name already exists." } },
        { status: 409 }
      );
    }
    console.error("Conversation group create failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json(
      { error: { code: "GROUP_SAVE_FAILED", message: "Could not save the group." } },
      { status: 503 }
    );
  }
}
