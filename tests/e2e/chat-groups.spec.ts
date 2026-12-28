import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const UPDATED_AT = "2026-12-28T12:00:00.000Z";

type MockGroup = { id: string; name: string; updatedAt: string };
type MockChat = {
  id: string;
  title: string;
  pinned: boolean;
  groupId: string | null;
  updatedAt: string;
  active: boolean;
  _count: { messages: number };
};

type MockChatGroupState = {
  groups: MockGroup[];
  chats: MockChat[];
  deletedChatIds: string[];
  renamedGroupIds: string[];
};

async function mockChatGroupApis(
  page: Page,
  options: { groups?: Array<{ id: string; name: string }>; chats?: Array<Partial<MockChat> & { id: string; title: string }> } = {}
): Promise<MockChatGroupState> {
  const state: MockChatGroupState = {
    groups: (options.groups ?? []).map((group) => ({ ...group, updatedAt: UPDATED_AT })),
    chats: (options.chats ?? [
      { id: "chat-a", title: "Chat A", active: true },
      { id: "chat-b", title: "Chat B", active: false }
    ]).map((chat) => ({
      id: chat.id,
      title: chat.title,
      pinned: chat.pinned ?? false,
      groupId: chat.groupId ?? null,
      updatedAt: chat.updatedAt ?? UPDATED_AT,
      active: chat.active ?? false,
      _count: chat._count ?? { messages: 1 }
    })),
    deletedChatIds: [],
    renamedGroupIds: []
  };
  let nextGroup = state.groups.length + 1;

  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ollamaReachable: true }) })
  );
  await page.route("**/api/v1/skills", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ skills: [] }) })
  );

  await page.route(/\/api\/v1\/conversation-groups(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (url.pathname === "/api/v1/conversation-groups") {
      if (method === "GET") {
        const payload = state.groups.map((group) => ({
          ...group,
          conversationCount: state.chats.filter((chat) => chat.groupId === group.id).length
        }));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
        return;
      }
      if (method === "POST") {
        const body = request.postDataJSON() as { name: string };
        const name = body.name.trim();
        if (!name) {
          await route.fulfill({
            status: 422,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "INVALID_GROUP", message: "Group name must be between 1 and 60 characters." } })
          });
          return;
        }
        if (state.groups.some((group) => group.name === name)) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "GROUP_EXISTS", message: "A group with this name already exists." } })
          });
          return;
        }
        const group = { id: `group-${nextGroup++}`, name, updatedAt: UPDATED_AT };
        state.groups.push(group);
        await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(group) });
        return;
      }
    }

    if (url.pathname.startsWith("/api/v1/conversation-groups/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/v1/conversation-groups/".length));
      const group = state.groups.find((item) => item.id === id);
      if (!group) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "GROUP_NOT_FOUND", message: "Group not found." } })
        });
        return;
      }
      if (method === "PATCH") {
        const body = request.postDataJSON() as { name: string };
        const name = body.name.trim();
        if (state.groups.some((item) => item.id !== id && item.name === name)) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "GROUP_EXISTS", message: "A group with this name already exists." } })
          });
          return;
        }
        group.name = name;
        group.updatedAt = UPDATED_AT;
        state.renamedGroupIds.push(id);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(group) });
        return;
      }
      if (method === "DELETE") {
        let ungroupedCount = 0;
        for (const chat of state.chats) {
          if (chat.groupId === id) {
            chat.groupId = null;
            ungroupedCount += 1;
          }
        }
        state.groups = state.groups.filter((item) => item.id !== id);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, ungroupedCount })
        });
        return;
      }
    }
    await route.continue();
  });

  await page.route(/\/api\/v1\/conversations(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (url.pathname === "/api/v1/conversations" && method === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.chats) });
      return;
    }
    if (url.pathname === "/api/v1/conversations/search" && method === "GET") {
      const query = (url.searchParams.get("q") ?? "").toLowerCase();
      const matches = state.chats.filter((chat) => chat.title.toLowerCase().includes(query));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(matches) });
      return;
    }
    if (url.pathname === "/api/v1/conversations" && method === "POST") {
      const chat: MockChat = {
        id: `chat-new-${Date.now()}`,
        title: "New conversation",
        pinned: false,
        groupId: null,
        updatedAt: UPDATED_AT,
        active: false,
        _count: { messages: 0 }
      };
      state.chats.unshift(chat);
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(chat) });
      return;
    }
    if (url.pathname.startsWith("/api/v1/conversations/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/v1/conversations/".length));
      const chat = state.chats.find((item) => item.id === id);
      if (method === "GET") {
        if (!chat) {
          await route.fulfill({
            status: 404,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "NOT_FOUND", message: "Conversation not found." } })
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: chat.id,
            title: chat.title,
            pinned: chat.pinned,
            groupId: chat.groupId,
            createdAt: UPDATED_AT,
            updatedAt: chat.updatedAt,
            messages: [
              {
                id: `${chat.id}-message-1`,
                conversationId: chat.id,
                role: "USER",
                content: `Hello from ${chat.title}`,
                modelName: null,
                regeneratesMessageId: null,
                createdAt: UPDATED_AT
              }
            ],
            runs: [],
            active: false
          })
        });
        return;
      }
      if (!chat) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } })
        });
        return;
      }
      if (method === "PATCH") {
        const body = request.postDataJSON() as { groupId: string | null };
        if (body.groupId !== null && !state.groups.some((group) => group.id === body.groupId)) {
          await route.fulfill({
            status: 404,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "GROUP_NOT_FOUND", message: "Group not found." } })
          });
          return;
        }
        chat.groupId = body.groupId;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ id: chat.id, groupId: chat.groupId })
        });
        return;
      }
      if (method === "DELETE") {
        if (chat.active) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "CONVERSATION_ACTIVE",
                message: "Stop the active run before deleting this conversation."
              }
            })
          });
          return;
        }
        state.chats = state.chats.filter((item) => item.id !== id);
        state.deletedChatIds.push(id);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
        return;
      }
    }
    await route.continue();
  });

  return state;
}

test("creates, collapses, renames, deletes groups and moves chats without deleting them", async ({ page }) => {
  const state = await mockChatGroupApis(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  await page.getByRole("button", { name: "New group" }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("Work");
  await page.getByRole("button", { name: "Create group" }).click();

  const workRegion = page.getByRole("region", { name: "Group Work" });
  await expect(workRegion).toBeVisible();
  const workToggle = page.getByRole("button", { name: "Work (0)", exact: true });
  await expect(workToggle).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Chat actions for Chat A" }).click();
  await page.getByLabel("Move Chat A to group").selectOption({ label: "Work" });
  await expect(workRegion.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Ungrouped" }).getByRole("button", { name: "Chat B", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Work (1)", exact: true })).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Work (1)", exact: true }).click();
  await expect(page.getByRole("button", { name: "Work (1)", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(workRegion.getByRole("button", { name: "Chat A — active run", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Work (1)", exact: true }).click();
  await expect(workRegion.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Rename group Work" }).click();
  const renameInput = page.getByRole("textbox", { name: "Rename group Work" });
  await expect(renameInput).toHaveValue("Work");
  await renameInput.fill("Projects");
  await page.getByRole("button", { name: "Save group" }).click();
  await expect(page.getByRole("region", { name: "Group Projects" })).toBeVisible();
  expect(state.renamedGroupIds).toHaveLength(1);

  await page.getByRole("button", { name: "Delete group Projects" }).click();
  const dialog = page.getByRole("dialog", { name: 'Delete group "Projects"?' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Chats in this group will move to Ungrouped. Chats are not deleted.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("region", { name: "Group Projects" })).toBeVisible();

  await page.getByRole("button", { name: "Delete group Projects" }).click();
  await page.getByRole("dialog", { name: 'Delete group "Projects"?' }).getByRole("button", { name: "Delete group" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("region", { name: "Group Projects" })).toHaveCount(0);

  const ungrouped = page.getByRole("region", { name: "Ungrouped" });
  await expect(ungrouped.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
  await expect(ungrouped.getByRole("button", { name: "Chat B", exact: true })).toBeVisible();
  expect(state.chats).toHaveLength(2);
  expect(state.chats.every((chat) => chat.groupId === null)).toBe(true);

  const metrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight
  }));
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
});

test("grouped sidebar fits desktop and mobile viewports without overflow", async ({ browser }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await mockChatGroupApis(page, {
      groups: [{ id: "group-work", name: "Work" }],
      chats: [
        { id: "chat-a", title: "Chat A", groupId: "group-work", active: true },
        { id: "chat-b", title: "Chat B", groupId: null, active: false }
      ]
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Recent chats (2)" }).click();
    await expect(page.getByRole("region", { name: "Group Work" })).toBeVisible();

    const panelBox = await page.locator("#chat-history-panel").boundingBox();
    expect(panelBox).not.toBeNull();
    if (!panelBox) throw new Error("Chat history panel has no bounding box.");
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.y).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(viewport.height + 1);

    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth
    }));
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.horizontalOverflow).toBeLessThanOrEqual(1);
    await context.close();
  }
});

test("search remains flat across grouped chats and clear restores groups", async ({ page }) => {
  await mockChatGroupApis(page, {
    groups: [{ id: "group-work", name: "Work" }],
    chats: [
      { id: "chat-a", title: "Chat A", groupId: "group-work", active: true },
      { id: "chat-b", title: "Chat B", groupId: null, active: false }
    ]
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  await expect(page.getByRole("region", { name: "Group Work" })).toBeVisible();

  const search = page.getByRole("textbox", { name: "Search conversations" });
  await search.fill("Chat A");
  const list = page.getByRole("navigation", { name: "Conversations" });
  await expect(list.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Group Work" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New group" })).toHaveCount(0);

  await search.fill("");
  await expect(page.getByRole("region", { name: "Group Work" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New group" })).toBeVisible();
});

test("refuses to delete a chat with an active run and keeps it in the list", async ({ page }) => {
  const state = await mockChatGroupApis(page);
  await page.goto("/?conversation=chat-a");
  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  await page.getByRole("button", { name: "Chat actions for Chat A" }).click();
  await page.getByRole("button", { name: "Delete chat" }).click();

  const dialog = page.getByRole("dialog", { name: 'Delete chat "Chat A"?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog).toContainText("This permanently deletes the chat and its messages. This cannot be undone.");

  await dialog.getByRole("button", { name: "Delete chat" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Stop the active run before deleting this conversation.");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
  expect(state.deletedChatIds).toEqual([]);

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
});

test("deletes an inactive chat after confirmation, resets the workspace and clears the URL", async ({ page }) => {
  const state = await mockChatGroupApis(page);
  await page.goto("/?conversation=chat-b");
  await expect(page.getByRole("heading", { name: "Chat B" })).toBeVisible();
  await page.getByRole("button", { name: "Recent chats (2)" }).click();

  await page.getByRole("button", { name: "Chat actions for Chat B" }).click();
  await page.getByRole("button", { name: "Delete chat" }).click();
  const dialog = page.getByRole("dialog", { name: 'Delete chat "Chat B"?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Chat B", exact: true })).toBeVisible();
  expect(state.deletedChatIds).toEqual([]);

  await page.getByRole("button", { name: "Chat actions for Chat B" }).click();
  await page.getByRole("button", { name: "Delete chat" }).click();
  await page.getByRole("dialog", { name: 'Delete chat "Chat B"?' }).getByRole("button", { name: "Delete chat" }).click();

  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: "Chat B", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "What are we working on?" })).toBeVisible();
  expect(new URL(page.url()).searchParams.has("conversation")).toBe(false);
  expect(state.deletedChatIds).toEqual(["chat-b"]);
  expect(state.chats.map((chat) => chat.id)).toEqual(["chat-a"]);
  await expect(page.getByRole("button", { name: "Chat A — active run", exact: true })).toBeVisible();
});

test("confirmation dialog fits a narrow mobile viewport without overflow", async ({ browser }) => {
  const viewport = { width: 390, height: 844 };
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await mockChatGroupApis(page, {
    groups: [{ id: "group-work", name: "Work" }],
    chats: [
      { id: "chat-a", title: "Chat A", groupId: "group-work", active: true },
      { id: "chat-b", title: "Chat B", groupId: null, active: false }
    ]
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  await page.getByRole("button", { name: "Delete group Work" }).click();

  const dialog = page.getByRole("dialog", { name: 'Delete group "Work"?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (!box) throw new Error("Confirmation dialog has no bounding box.");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#chat-history-panel")).toBeVisible();
  await context.close();
});

test("search mode keeps move and delete actions in sync with the backing chats", async ({ page }) => {
  const state = await mockChatGroupApis(page, {
    groups: [{ id: "group-work", name: "Work" }],
    chats: [
      { id: "chat-a", title: "Chat A", groupId: null, active: false },
      { id: "chat-b", title: "Chat B", groupId: null, active: false }
    ]
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  const search = page.getByRole("textbox", { name: "Search conversations" });
  await search.fill("Chat");

  await page.getByRole("button", { name: "Chat actions for Chat A" }).click();
  const moveSelect = page.getByLabel("Move Chat A to group");
  await expect(moveSelect).toHaveValue("");
  await moveSelect.selectOption({ label: "Work" });
  await expect(page.getByLabel("Move Chat A to group")).toHaveCount(0);
  await page.getByRole("button", { name: "Chat actions for Chat A" }).click();
  await expect(page.getByLabel("Move Chat A to group")).toHaveValue("group-work");
  expect(state.chats.find((chat) => chat.id === "chat-a")?.groupId).toBe("group-work");

  await page.getByRole("button", { name: "Chat actions for Chat B" }).click();
  await page.getByRole("button", { name: "Delete chat" }).click();
  const dialog = page.getByRole("dialog", { name: 'Delete chat "Chat B"?' });
  await dialog.getByRole("button", { name: "Delete chat" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Chat B", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Chat A", exact: true })).toBeVisible();
  expect(state.deletedChatIds).toEqual(["chat-b"]);
});

test("confirmation dialog traps focus and restores it to the trigger on close", async ({ page }) => {
  await mockChatGroupApis(page, {
    groups: [{ id: "group-work", name: "Work" }],
    chats: [{ id: "chat-a", title: "Chat A", groupId: "group-work", active: false }]
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Recent chats (1)" }).click();
  const trigger = page.getByRole("button", { name: "Delete group Work" });
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: 'Delete group "Work"?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog).toHaveAttribute("aria-describedby", "chat-confirm-description");

  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Delete group" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Delete group" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
