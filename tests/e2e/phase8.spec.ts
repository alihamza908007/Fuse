import { expect, test, type Page } from "@playwright/test";

type SettingsRoot = { id: string; path: string; label: string; mode: string; updatedAt: string };
type BackupSummary = {
  id: string;
  createdAt: string;
  includeWorkspace: boolean;
  fileCount: number;
  totalBytes: number;
  latestMigration: string | null;
  migrationCount: number;
  backupDir: string;
};

function baseSettings() {
  return {
    directories: { memory: "/tmp/fuse-memory", workspace: "/tmp/fuse-workspace" },
    limits: {
      workerConcurrency: 1,
      maxAgentSteps: 8,
      contextTokenBudget: 12000,
      artifactRetentionDays: 30,
      approvalTtlHours: 24,
      webPort: 3210,
      dbPort: 5432,
      ollamaEndpoint: "http://127.0.0.1:11434"
    },
    roots: [] as SettingsRoot[],
    quietHours: { enabled: false, start: "00:00", end: "00:00" },
    dreamSchedule: { enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 },
    latestScheduledRun: null,
    activeDreamRun: null,
    updatedAt: "2026-12-24T01:02:03.000Z"
  };
}

async function interceptSettings(page: Page) {
  const settings = baseSettings();
  const rootsPayloads: unknown[] = [];
  const backups: BackupSummary[] = [
    {
      id: "existing-workspace-backup",
      createdAt: "2026-12-23T08:00:00.000Z",
      includeWorkspace: true,
      fileCount: 4,
      totalBytes: 4096,
      latestMigration: "m17",
      migrationCount: 17,
      backupDir: "/tmp/fuse-memory/backups/system/existing-workspace-backup"
    },
    {
      id: "existing-memory-backup",
      createdAt: "2026-12-23T07:00:00.000Z",
      includeWorkspace: false,
      fileCount: 2,
      totalBytes: 1024,
      latestMigration: "m17",
      migrationCount: 17,
      backupDir: "/tmp/fuse-memory/backups/system/existing-memory-backup"
    }
  ];
  const backupPayloads: unknown[] = [];
  const restorePayloads: unknown[] = [];

  await page.route("**/api/v1/settings", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(settings) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(settings) });
  });
  await page.route("**/api/v1/settings/roots", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(settings.roots) });
      return;
    }
    const body = route.request().postDataJSON() as { path: string; label: string; mode: string };
    rootsPayloads.push(body);
    const root: SettingsRoot = {
      id: "root-new",
      path: body.path,
      label: body.label,
      mode: body.mode,
      updatedAt: "2026-12-24T10:00:00.000Z"
    };
    settings.roots = [...settings.roots, root];
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(root) });
  });
  await page.route("**/api/v1/settings/backups", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(backups) });
  });
  await page.route("**/api/v1/settings/backup", async (route) => {
    const body = route.request().postDataJSON() as { includeWorkspace?: boolean };
    backupPayloads.push(body);
    const created: BackupSummary = {
      id: "created-backup",
      createdAt: "2026-12-24T12:00:00.000Z",
      includeWorkspace: body.includeWorkspace ?? false,
      fileCount: body.includeWorkspace ? 3 : 2,
      totalBytes: 2048,
      latestMigration: "m17",
      migrationCount: 17,
      backupDir: "/tmp/fuse-memory/backups/system/created-backup"
    };
    backups.unshift(created);
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(created) });
  });
  await page.route("**/api/v1/settings/restore", async (route) => {
    const body = route.request().postDataJSON() as {
      backupId: string;
      confirmation: string;
      restoreWorkspace: boolean;
      restoreDatabase: boolean;
      switchConnection: boolean;
    };
    restorePayloads.push(body);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        backupId: body.backupId,
        restoredMemory: true,
        restoredWorkspace: body.restoreWorkspace,
        restoredDatabase: body.restoreDatabase,
        switchedDatabase: body.switchConnection,
        restartRequired: body.switchConnection,
        preRestorePaths: { memory: "/tmp/fuse-memory.pre-restore", workspace: null }
      })
    });
  });

  return { settings, rootsPayloads, backups, backupPayloads, restorePayloads };
}

test("settings adds an approved root and refreshes the list", async ({ page }) => {
  const state = await interceptSettings(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Approved roots", exact: true })).toBeVisible();
  await page.getByLabel("Directory path").fill("/tmp/projects");
  await page.getByLabel("Label").fill("Projects");
  await page.locator("#root-mode").selectOption("READ_WRITE");
  await page.getByRole("button", { name: "Add approved root" }).click();

  await expect(page.getByText("Approved root added.")).toBeVisible();
  expect(state.rootsPayloads).toEqual([{ path: "/tmp/projects", label: "Projects", mode: "READ_WRITE" }]);
  const rootRow = page.locator(".settings-table tbody tr", { hasText: "Projects" });
  await expect(rootRow).toContainText("/tmp/projects");
  await expect(rootRow).toContainText("READ_WRITE");
  await expect(page.getByLabel("Directory path")).toHaveValue("");
  await expect(page.getByLabel("Label")).toHaveValue("");
});

test("settings creates a backup and restores it only after typed confirmation", async ({ page }) => {
  const state = await interceptSettings(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Backup and restore", exact: true })).toBeVisible();
  await expect(page.getByText("created-backup")).toHaveCount(0);

  await page.getByLabel("Include workspace files").check();
  await page.getByRole("button", { name: "Create backup" }).click();
  await expect(page.getByText("Backup created.")).toBeVisible();
  expect(state.backupPayloads).toEqual([{ includeWorkspace: true }]);
  await expect(page.locator(".settings-table tbody tr", { hasText: "created-backup" })).toContainText("Memory + workspace");

  const restoreButton = page.getByRole("button", { name: "Restore selected backup" });
  await expect(restoreButton).toBeDisabled();
  const workspaceCheckbox = page.getByLabel("Restore workspace files");
  await expect(workspaceCheckbox).toBeEnabled();
  const switchCheckbox = page.getByLabel("Switch the .env database connection after restore (requires restart)");
  await expect(switchCheckbox).toBeDisabled();

  await page.locator("#restore-backup").selectOption("existing-memory-backup");
  await expect(workspaceCheckbox).toBeDisabled();
  await page.locator("#restore-backup").selectOption("created-backup");
  await expect(workspaceCheckbox).toBeEnabled();

  await page.getByLabel("Type RESTORE to confirm").fill("restore");
  await expect(restoreButton).toBeDisabled();
  await page.getByLabel("Type RESTORE to confirm").fill("RESTORE");
  await expect(restoreButton).toBeEnabled();

  await workspaceCheckbox.check();
  const databaseCheckbox = page.getByLabel("Restore database into a fresh fuse_restore database");
  await expect(switchCheckbox).toBeDisabled();
  await databaseCheckbox.check();
  await expect(switchCheckbox).toBeEnabled();
  await switchCheckbox.check();
  await restoreButton.click();

  await expect(page.getByText("Restore completed. Restart Fuse to use the restored database connection.")).toBeVisible();
  await expect(page.getByText("/tmp/fuse-memory.pre-restore")).toBeVisible();
  expect(state.restorePayloads).toEqual([
    {
      backupId: "created-backup",
      confirmation: "RESTORE",
      restoreWorkspace: true,
      restoreDatabase: true,
      switchConnection: true
    }
  ]);
});
