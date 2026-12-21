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
