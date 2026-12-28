import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const UPDATED_AT = "2026-12-21T12:00:00.000Z";

const CHATS = Array.from({ length: 30 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    id: `chat-${number}`,
    title: `Chat ${number}`,
    pinned: false,
    updatedAt: UPDATED_AT,
    active: false,
    _count: { messages: 1 }
  };
});

async function mockChatApis(page: Page) {
  await page.route("**/api/v1/conversation-groups", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route(/\/api\/v1\/conversations(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      await route.continue();
      return;
    }
    if (url.pathname === "/api/v1/conversations") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CHATS) });
      return;
    }
    if (url.pathname === "/api/v1/conversations/search") {
      const query = (url.searchParams.get("q") ?? "").toLowerCase();
      const matches = CHATS.filter((chat) => chat.title.toLowerCase().includes(query));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(matches) });
      return;
    }
    if (url.pathname.startsWith("/api/v1/conversations/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/v1/conversations/".length));
      const chat = CHATS.find((item) => item.id === id);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id,
          title: chat?.title ?? "Conversation",
          pinned: false,
          createdAt: UPDATED_AT,
          updatedAt: UPDATED_AT,
          messages: [
            {
              id: `${id}-message-1`,
              conversationId: id,
              role: "USER",
              content: `Hello from ${chat?.title ?? id}`,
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
    await route.continue();
  });
}

const TWO_CHATS = [
  { id: "chat-a", title: "Chat A", pinned: false, updatedAt: UPDATED_AT, active: true, _count: { messages: 1 } },
  { id: "chat-b", title: "Chat B", pinned: false, updatedAt: UPDATED_AT, active: false, _count: { messages: 1 } }
];

function chatMessage(id: string, conversationId: string, role: "USER" | "ASSISTANT", content: string) {
  return { id, conversationId, role, content, modelName: null, regeneratesMessageId: null, createdAt: UPDATED_AT };
}

async function mockTwoChatApis(page: Page) {
  await page.route("**/api/v1/conversation-groups", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route(/\/api\/v1\/conversations(?:\/|\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/conversations" && request.method() === "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "chat-new", title: "New conversation", pinned: false, updatedAt: UPDATED_AT, active: false, _count: { messages: 0 } })
      });
      return;
    }
    if (request.method() !== "GET") {
      await route.continue();
      return;
    }
    if (url.pathname === "/api/v1/conversations") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(TWO_CHATS) });
      return;
    }
    if (url.pathname === "/api/v1/conversations/chat-a") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "chat-a",
          title: "Chat A",
          pinned: false,
          createdAt: UPDATED_AT,
          updatedAt: UPDATED_AT,
          messages: [chatMessage("a-user", "chat-a", "USER", "Question from Chat A")],
          runs: [{ id: "run-a" }],
          active: true
        })
      });
      return;
    }
    if (url.pathname === "/api/v1/conversations/chat-b") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "chat-b",
          title: "Chat B",
          pinned: false,
          createdAt: UPDATED_AT,
          updatedAt: UPDATED_AT,
          messages: [chatMessage("b-user", "chat-b", "USER", "Hello from Chat B")],
          runs: [],
          active: false
        })
      });
      return;
    }
    await route.continue();
  });
}

test("chat history dropdown is collapsed by default and scrolls internally", async ({ page }) => {
  await mockChatApis(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const toggle = page.getByRole("button", { name: "Recent chats (30)" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toContainText("Recent chats (30)");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("aria-controls", "chat-history-panel");
  await expect(page.getByRole("navigation", { name: "Conversations" })).toBeHidden();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const list = page.getByRole("navigation", { name: "Conversations" });
  await expect(list).toBeVisible();

  const metrics = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY
  }));
  expect(metrics.overflowY).toMatch(/auto|scroll/);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  const pageMetrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight
  }));
  expect(pageMetrics.scrollHeight).toBeLessThanOrEqual(pageMetrics.innerHeight + 1);
});

test("chat search filters, opening a chat closes the dropdown", async ({ page }) => {
  await mockChatApis(page);
  await page.goto("/");

  await page.getByRole("button", { name: "Recent chats (30)" }).click();
  await page.getByRole("textbox", { name: "Search conversations" }).fill("Chat 30");
  const list = page.getByRole("navigation", { name: "Conversations" });
  await expect(list.getByRole("button", { name: "Chat 30", exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "Chat 01", exact: true })).toHaveCount(0);

  await list.getByRole("button", { name: "Chat 30", exact: true }).click();
  await expect(page.getByText("Hello from Chat 30")).toBeVisible();
  const toggle = page.getByRole("button", { name: "Recent chats (30)" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("navigation", { name: "Conversations" })).toBeHidden();
});

test("Escape closes the chat dropdown and restores focus", async ({ page }) => {
  await mockChatApis(page);
  await page.goto("/");

  const toggle = page.getByRole("button", { name: "Recent chats (30)" });
  await toggle.click();
  await expect(page.getByRole("navigation", { name: "Conversations" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "Conversations" })).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
});

test("mobile chat history flyout fits the viewport and does not overflow", async ({ page }) => {
  await mockChatApis(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const toggle = page.getByRole("button", { name: "Recent chats (30)" });
  await expect(toggle).toBeVisible();
  await toggle.click();

  const list = page.getByRole("navigation", { name: "Conversations" });
  await expect(list).toBeVisible();
  const panel = page.locator("#chat-history-panel");
  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  if (!box) throw new Error("Chat history panel has no bounding box.");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(844);

  const metrics = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY
  }));
  expect(metrics.overflowY).toMatch(/auto|scroll/);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("short landscape viewport keeps sidebar links reachable and history usable", async ({ page }) => {
  await mockChatApis(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/");

  const toggle = page.getByRole("button", { name: "Recent chats (30)" });
  await expect(toggle).toBeVisible();
  const sideLinks = page.locator(".side-links");
  expect(await sideLinks.evaluate((element) => getComputedStyle(element).overflowY)).toMatch(/auto|scroll/);

  const setup = page.getByRole("link", { name: "Setup" });
  await setup.scrollIntoViewIfNeeded();
  await expect(setup).toBeInViewport();

  await toggle.click();
  const search = page.getByRole("textbox", { name: "Search conversations" });
  await expect(search).toBeVisible();
  const searchBox = await search.boundingBox();
  expect(searchBox).not.toBeNull();
  if (!searchBox) throw new Error("Chat search input has no bounding box.");
  expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(390);

  const list = page.getByRole("navigation", { name: "Conversations" });
  await expect(list).toBeVisible();
  const metrics = await list.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY
  }));
  expect(metrics.overflowY).toMatch(/auto|scroll/);
  expect(metrics.clientHeight).toBeGreaterThan(20);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  await setup.scrollIntoViewIfNeeded();
  await expect(setup).toBeInViewport();
  const pageMetrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight
  }));
  expect(pageMetrics.scrollHeight).toBeLessThanOrEqual(pageMetrics.innerHeight + 1);
});

test("deep-linked active conversation streams its reply and re-enables the composer", async ({ page }) => {
  await mockTwoChatApis(page);
  const finalMessages = [
    chatMessage("a-user", "chat-a", "USER", "Question from Chat A"),
    chatMessage("a-assistant", "chat-a", "ASSISTANT", "Deep link answer")
  ];
  await page.route("**/api/v1/runs/run-a/events", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: `event: update\ndata: ${JSON.stringify({ id: "run-a", status: "completed", error: null, messages: finalMessages })}\n\n`
    });
  });

  await page.goto("/?conversation=chat-a");

  await expect(page.getByText("Deep link answer")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
});

test("switching away from an active run clears busy state and ignores stale events", async ({ page }) => {
  await mockTwoChatApis(page);
  let releaseRun!: () => void;
  const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
  const staleMessages = [
    chatMessage("a-user", "chat-a", "USER", "Question from Chat A"),
    chatMessage("a-assistant", "chat-a", "ASSISTANT", "Stale reply from Chat A")
  ];
  await page.route("**/api/v1/runs/run-a/events", async (route) => {
    await runGate;
    try {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: `event: update\ndata: ${JSON.stringify({ id: "run-a", status: "completed", error: null, messages: staleMessages })}\n\n`
      });
    } catch {
      // The client closed the stream after switching conversations.
    }
  });

  const runRequest = page.waitForRequest("**/api/v1/runs/run-a/events");
  await page.goto("/?conversation=chat-a");
  await runRequest;
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeDisabled();

  await page.getByRole("button", { name: "Recent chats (2)" }).click();
  await page.getByRole("navigation", { name: "Conversations" }).getByRole("button", { name: "Chat B", exact: true }).click();

  await expect(page.getByText("Hello from Chat B")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);

  releaseRun();
  await page.waitForTimeout(300);

  await expect(page.getByText("Stale reply from Chat A")).toHaveCount(0);
  await expect(page.getByText("Hello from Chat B")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeEnabled();
});

test("starting a new conversation while a run is active clears the run state", async ({ page }) => {
  await mockTwoChatApis(page);
  let releaseRun!: () => void;
  const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
  await page.route("**/api/v1/runs/run-a/events", async (route) => {
    await runGate;
    try {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: ""
      });
    } catch {
      // The client closed the stream after starting a new conversation.
    }
  });

  const runRequest = page.waitForRequest("**/api/v1/runs/run-a/events");
  await page.goto("/?conversation=chat-a");
  await runRequest;
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

  await page.getByRole("button", { name: "New conversation" }).click();

  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect(page.getByText("What are we working on?")).toBeVisible();
  releaseRun();
});

test("deep-linking a missing conversation reports not found instead of a database outage", async ({ page }) => {
  await page.route("**/api/v1/conversation-groups", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route(/\/api\/v1\/conversations(?:\/|\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/conversations") {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      return;
    }
    if (url.pathname === "/api/v1/conversations/missing") {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "NOT_FOUND", message: "Conversation not found." } }) });
      return;
    }
    await route.continue();
  });

  await page.goto("/?conversation=missing");

  await expect(page.locator(".notice[role=\"alert\"]")).toHaveText("Conversation not found.");
});
