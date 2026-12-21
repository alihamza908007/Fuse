import { expect, test } from "@playwright/test";

test("chat shell links to the foundation workspaces", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Command Center/ })).toHaveAttribute("href", "/command-center");
  await expect(page.getByRole("link", { name: /Setup/ })).toHaveAttribute("href", "/setup");
  await expect(page.getByRole("link", { name: "Models", exact: true })).toHaveAttribute("href", "/models");
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("href", "/settings");
});

test("command center renders live service readiness", async ({ page }) => {
  await page.goto("/command-center");
  await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Database" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ollama" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Worker" })).toBeVisible();
});

test("setup page presents readiness checks", async ({ page }) => {
  await page.goto("/setup");
  await expect(page.getByRole("heading", { name: "Make FUSE yours." })).toBeVisible();
  await expect(page.getByText(/Database/i).first()).toBeVisible();
});

test("memory explorer renders the canonical file workspace", async ({ page }) => {
  await page.goto("/memory");
  await expect(page.getByRole("heading", { name: "Memory", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reindex memory" })).toBeVisible();
});

test("task center renders durable work lanes", async ({ page }) => {
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Task instruction" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Pending/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Expired artifacts" })).toBeVisible();
});

test("chat links to the task center", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: /Tasks/ })).toHaveAttribute("href", "/tasks");
});
