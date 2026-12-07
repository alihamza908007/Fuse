import { test, expect } from "@playwright/test";

test("command center renders without crashing", async ({ page }) => {
  await page.goto("/");
  // Verify the page loads and shows the command center heading
  await expect(page.locator("h1")).toContainText("FUSE Command Center");
  // Verify the health status section is present
  await expect(page.locator(".system-health")).toBeVisible();
});

test("model list loads from API", async ({ page }) => {
  await page.goto("/");
  // Wait for models to load
  await expect(page.locator(".available-models")).toBeVisible();
  // Check that at least some models are displayed or the empty state is shown
  const modelCount = page.locator(".model-item").count();
  // Either models are listed or empty state is shown
  await expect(
    page.locator(".model-item").first() | page.locator(".empty-state")
  ).toBeVisible();
});

test("status pill shows system status", async ({ page }) => {
  await page.goto("/");
  // Wait for status to load
  await expect(page.locator(".status-pill")).toBeVisible();
  // Check that a status indicator is present
  const statusIndicators = page.locator(".status-pill");
  await expect(statusIndicators.first()).toBeVisible();
});