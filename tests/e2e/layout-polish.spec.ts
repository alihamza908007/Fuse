import { expect, test } from "@playwright/test";

const ROUTES_WITH_UNIFIED_WIDTH = ["/tasks", "/skills", "/mcp", "/command-center", "/automation", "/setup"];

test("app page containers share the unified 1240px width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const route of ROUTES_WITH_UNIFIED_WIDTH) {
    await page.goto(route);
    const width = await page.evaluate(() => {
      const first = document.querySelector("main > *");
      return first ? first.getBoundingClientRect().width : 0;
    });
    expect(Math.round(width)).toBe(1240);
  }
});

test("tasks heading is left-aligned and matches page heading typography", async ({ page }) => {
  await page.goto("/tasks");
  const info = await page.evaluate(() => {
    const eyebrow = document.querySelector("main .task-content .setup-eyebrow");
    const h1 = document.querySelector("main .task-content h1");
    if (!eyebrow || !h1) return null;
    const style = getComputedStyle(h1);
    return {
      delta: Math.abs(eyebrow.getBoundingClientRect().x - h1.getBoundingClientRect().x),
      fontWeight: style.fontWeight,
      fontSize: parseFloat(style.fontSize)
    };
  });
  expect(info).not.toBeNull();
  expect(info!.delta).toBeLessThan(1);
  expect(info!.fontWeight).toBe("500");
  expect(info!.fontSize).toBe(34);
});

test("tasks hides the dead detail column when there are no tasks", async ({ page }) => {
  await page.route("**/api/v1/tasks", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [] }) }));
  await page.route("**/api/v1/artifacts/retention", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: 0, bytes: 0 }) }));
  await page.goto("/tasks");
  await expect(page.locator("main .task-detail")).toHaveCount(0);
});

test("skills empty preview is vertically centered", async ({ page }) => {
  await page.route("**/api/v1/skills", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ skills: [] }) }));
  await page.route("**/api/v1/skills/settings", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ settings: { roots: [], autoMatchLimit: 3, minScore: 0.1, maxInstructionsChars: 4000 } }) }));
  await page.goto("/skills");
  const delta = await page.evaluate(() => {
    const panel = document.querySelector("main .skills-panel.skills-detail");
    const empty = document.querySelector("main .skills-detail-empty");
    if (!panel || !empty) return 9999;
    const panelCenter = panel.getBoundingClientRect().top + panel.getBoundingClientRect().height / 2;
    const emptyCenter = empty.getBoundingClientRect().top + empty.getBoundingClientRect().height / 2;
    return Math.abs(panelCenter - emptyCenter);
  });
  expect(delta).toBeLessThan(2);
});

test("setup cards use the shared card radius", async ({ page }) => {
  await page.goto("/tasks");
  const radius = await page.evaluate(() => getComputedStyle(document.querySelector("main .setup-card")).borderRadius);
  expect(parseFloat(radius)).toBe(10);
});

test("status pills use at least 10px", async ({ page }) => {
  await page.route("**/api/v1/tasks", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [{ id: "t1", title: "T", instruction: "I", status: "PENDING", priority: 0, error: null, result: null, createdAt: "2026-01-01T00:00:00.000Z", workerId: null }] }) }));
  await page.route("**/api/v1/artifacts/retention", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: 0, bytes: 0 }) }));
  await page.goto("/tasks");
  const fontSize = await page.locator("main .task-status").first().evaluate((el) => getComputedStyle(el).fontSize);
  expect(parseFloat(fontSize)).toBeGreaterThanOrEqual(10);
});

test("chat welcome has no transform offset", async ({ page }) => {
  await page.goto("/");
  const transform = await page.evaluate(() => getComputedStyle(document.querySelector("main .welcome")).transform);
  expect(transform).toBe("none");
});
