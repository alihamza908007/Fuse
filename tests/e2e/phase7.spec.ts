import { expect, test } from "@playwright/test";

test("command palette navigates to a workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  await page.getByRole("combobox", { name: "Search commands" }).fill("settings");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings$/);
});

test("palette does not hijack typing and closes with Escape", async ({ page }) => {
  await page.goto("/");
  const textbox = page.getByRole("textbox", { name: "Message FUSE" });
  await textbox.click();
  await textbox.fill("");
  await page.keyboard.type("hello world");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
  await expect(textbox).toHaveValue("hello world");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(textbox).toHaveValue("hello world");
});

test("command palette traps focus and restores it", async ({ page }) => {
  await page.goto("/command-center");
  const trigger = page.getByRole("button", { name: "Command palette", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  for (let index = 0; index < 3; index += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("theme preference persists across reloads", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("models page renders all management sections", async ({ page }) => {
  await page.goto("/models");
  await expect(page.getByRole("heading", { name: "Model Management", level: 1 })).toBeVisible();
  for (const heading of ["Connection", "Installed models", "Running models", "Model roles", "Test request"]) {
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
});

test("settings page renders aggregate sections", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", exact: true, level: 1 })).toBeVisible();
  for (const heading of ["Directories", "Approved roots", "Agent limits", "Quiet hours", "Dream schedule"]) {
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
  await expect(page.getByText("Memory directory")).toBeVisible();
  await expect(page.getByText("Workspace directory")).toBeVisible();
});

test("command center renders every live section", async ({ page }) => {
  await page.goto("/command-center");
  for (const heading of [
    "Command Center",
    "System health",
    "Active tasks",
    "Reminders",
    "Notifications",
    "Recent memory activity",
    "Quick actions"
  ]) {
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("textbox", { name: "Ask FUSE anything" })).toBeVisible();
});

test("mobile navigation opens, navigates and closes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/command-center");
  await page.getByRole("button", { name: "Menu" }).click();
  const primaryNav = page.getByRole("navigation", { name: "Primary" });
  const modelsLink = primaryNav.getByRole("link", { name: "Models", exact: true });
  await expect(modelsLink).toBeVisible();
  await modelsLink.click();
  await expect(page).toHaveURL(/\/models$/);
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
});

test("mobile layouts do not overflow horizontally", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/command-center", "/models", "/settings"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(1);
  }
});

test("skip link moves focus to main content", async ({ page }) => {
  await page.goto("/models");
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to content" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
});
