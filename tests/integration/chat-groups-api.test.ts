import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../packages/database/src";
import { GET as listGroups, POST as createGroup } from "../../apps/web/src/app/api/v1/conversation-groups/route";
import { DELETE as deleteGroup, PATCH as renameGroup } from "../../apps/web/src/app/api/v1/conversation-groups/[id]/route";
import { PATCH as updateConversation, DELETE as deleteConversation } from "../../apps/web/src/app/api/v1/conversations/[id]/route";

const ORIGIN = "http://127.0.0.1:3210";
const PREFIX = "Fuse Chat Group API Test";
let sequence = 0;

function uniqueName(label: string): string {
  sequence += 1;
  return `${PREFIX} ${label} ${Date.now()}-${sequence}`;
}

function request(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { host: "127.0.0.1:3210", origin: ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function groupParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

function conversationParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function cleanup(): Promise<void> {
  await db.conversationGroup.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await db.conversation.deleteMany({ where: { title: { startsWith: PREFIX } } });
}

describe("chat groups API integration", () => {
  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await db.$disconnect();
  });

  it("creates, lists, renames and deletes a group while ungrouping chats instead of deleting them", async () => {
    const createdResponse = await createGroup(request("/api/v1/conversation-groups", "POST", { name: uniqueName("Group") }));
    expect(createdResponse.status).toBe(201);
    const group = await createdResponse.json() as { id: string; name: string };

    const grouped = await db.conversation.create({ data: { title: uniqueName("Chat grouped") } });
    const ungrouped = await db.conversation.create({ data: { title: uniqueName("Chat ungrouped") } });

    const assignResponse = await updateConversation(
      request(`/api/v1/conversations/${grouped.id}`, "PATCH", { groupId: group.id }),
      conversationParams(grouped.id)
    );
    expect(assignResponse.status).toBe(200);
    expect(await assignResponse.json()).toEqual({ id: grouped.id, groupId: group.id });

    const listed = await (await listGroups()).json() as Array<{ id: string; conversationCount: number }>;
    expect(listed.find((item) => item.id === group.id)?.conversationCount).toBe(1);

    const renamedResponse = await renameGroup(
      request(`/api/v1/conversation-groups/${group.id}`, "PATCH", { name: uniqueName("Renamed") }),
      groupParams(group.id)
    );
    expect(renamedResponse.status).toBe(200);

    const deleteResponse = await deleteGroup(
      request(`/api/v1/conversation-groups/${group.id}`, "DELETE"),
      groupParams(group.id)
    );
    expect(deleteResponse.status).toBe(200);
    expect(await deleteResponse.json()).toEqual({ ok: true, ungroupedCount: 1 });

    const remaining = await db.conversation.findMany({
      where: { id: { in: [grouped.id, ungrouped.id] } },
      select: { id: true, groupId: true }
    });
    expect(remaining).toHaveLength(2);
    expect(remaining.every((conversation) => conversation.groupId === null)).toBe(true);
    expect(await db.conversationGroup.findUnique({ where: { id: group.id } })).toBeNull();
  });

  it("rejects duplicate group names and assignment to a missing group without changing state", async () => {
    const first = await (await createGroup(
      request("/api/v1/conversation-groups", "POST", { name: uniqueName("First") })
    )).json() as { id: string; name: string };
    const second = await (await createGroup(
      request("/api/v1/conversation-groups", "POST", { name: uniqueName("Second") })
    )).json() as { id: string; name: string };

    const duplicateCreate = await createGroup(
      request("/api/v1/conversation-groups", "POST", { name: second.name })
    );
    expect(duplicateCreate.status).toBe(409);
    expect(await duplicateCreate.json()).toMatchObject({ error: { code: "GROUP_EXISTS" } });

    const duplicateRename = await renameGroup(
      request(`/api/v1/conversation-groups/${first.id}`, "PATCH", { name: second.name }),
      groupParams(first.id)
    );
    expect(duplicateRename.status).toBe(409);
    const unchangedGroup = await db.conversationGroup.findUnique({ where: { id: first.id } });
    expect(unchangedGroup?.name).toBe(first.name);

    const conversation = await db.conversation.create({ data: { title: uniqueName("Chat missing target") } });
    const missingGroup = await updateConversation(
      request(`/api/v1/conversations/${conversation.id}`, "PATCH", { groupId: "missing-group-id" }),
      conversationParams(conversation.id)
    );
    expect(missingGroup.status).toBe(404);
    expect(await missingGroup.json()).toMatchObject({ error: { code: "GROUP_NOT_FOUND" } });
    const unchangedConversation = await db.conversation.findUnique({ where: { id: conversation.id } });
    expect(unchangedConversation?.groupId).toBeNull();
  });

  it("refuses to delete a conversation with an active run and deletes it once the run finishes", async () => {
    const conversation = await db.conversation.create({ data: { title: uniqueName("Chat active") } });
    const message = await db.message.create({
      data: { conversationId: conversation.id, role: "USER", content: "Hello" }
    });
    const run = await db.agentRun.create({
      data: {
        conversationId: conversation.id,
        userMessageId: message.id,
        status: "RUNNING",
        heartbeatAt: new Date()
      }
    });

    const blocked = await deleteConversation(
      request(`/api/v1/conversations/${conversation.id}`, "DELETE"),
      conversationParams(conversation.id)
    );
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: "CONVERSATION_ACTIVE" } });
    expect(await db.conversation.findUnique({ where: { id: conversation.id } })).not.toBeNull();

    await db.agentRun.update({ where: { id: run.id }, data: { status: "COMPLETED" } });
    const deleted = await deleteConversation(
      request(`/api/v1/conversations/${conversation.id}`, "DELETE"),
      conversationParams(conversation.id)
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    expect(await db.conversation.findUnique({ where: { id: conversation.id } })).toBeNull();
    expect(await db.message.count({ where: { conversationId: conversation.id } })).toBe(0);
    expect(await db.agentRun.count({ where: { conversationId: conversation.id } })).toBe(0);
  });
});
