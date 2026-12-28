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
  for (const heading of ["Directories", "Approved roots", "Backup and restore", "Agent limits", "Quiet hours", "Dream schedule"]) {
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
  await expect(page.locator("#main")).toHaveAttribute("inert", "");
  const primaryNav = page.getByRole("navigation", { name: "Primary" });
  const modelsLink = primaryNav.getByRole("link", { name: "Models", exact: true });
  await expect(modelsLink).toBeVisible();
  await modelsLink.click();
  await expect(page).toHaveURL(/\/models$/);
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#main")).not.toHaveAttribute("inert", "");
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
    if (path === "/") {
      for (const selector of [".sidebar", ".chat-panel", ".chat-header", ".composer-wrap"]) {
        const box = await page.locator(selector).boundingBox();
        expect(box, `${selector} bounding box`).not.toBeNull();
        if (!box) continue;
        expect(box.x, `${selector} left edge`).toBeGreaterThanOrEqual(-1);
        expect(box.x + box.width, `${selector} right edge`).toBeLessThanOrEqual(391);
      }
    }
  }
});

test("theme radiogroup supports arrow, Home and End keys", async ({ page }) => {
  await page.goto("/settings");
  const dark = page.getByRole("radio", { name: "Dark" });
  const light = page.getByRole("radio", { name: "Light" });
  const system = page.getByRole("radio", { name: "System" });
  await dark.focus();
  await page.keyboard.press("ArrowRight");
  await expect(light).toBeChecked();
  await expect(light).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(system).toBeChecked();
  await expect(system).toBeFocused();
  await page.keyboard.press("Home");
  await expect(dark).toBeChecked();
  await expect(dark).toBeFocused();
  await page.keyboard.press("End");
  await expect(system).toBeChecked();
  await expect(system).toBeFocused();
});

test("saving one settings form preserves unsaved edits in the other", async ({ page }) => {
  let current = {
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
    roots: [],
    quietHours: { enabled: false, start: "00:00", end: "00:00" },
    dreamSchedule: { enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 },
    latestScheduledRun: null,
    activeDreamRun: null,
    updatedAt: "2026-12-21T01:02:03.000Z"
  };
  await page.route("**/api/v1/settings", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) });
      return;
    }
    const body = route.request().postDataJSON() as { quietHours?: typeof current.quietHours; dreamSchedule?: typeof current.dreamSchedule };
    current = {
      ...current,
      ...(body.quietHours ? { quietHours: body.quietHours } : {}),
      ...(body.dreamSchedule ? { dreamSchedule: body.dreamSchedule } : {})
    };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) });
  });

  await page.goto("/settings");
  await expect(page.getByText("Ollama endpoint")).toBeVisible();
  await expect(page.getByText("http://127.0.0.1:11434")).toBeVisible();
  await expect(page.getByText("Ollama base URL")).toHaveCount(0);
  const interval = page.getByLabel("Interval (hours)");
  await expect(interval).toHaveValue("24");
  await interval.fill("99");
  await page.getByRole("button", { name: "Save quiet hours" }).click();
  await expect(page.getByText("Quiet hours saved.")).toBeVisible();
  await expect(interval).toHaveValue("99");
});

test("settings shows a warning when saved values cannot be refreshed", async ({ page }) => {
  const warning =
    "Settings were saved, but the latest settings could not be reloaded. Refresh before making further changes.";
  let savedQuietHours = { enabled: false, start: "00:00", end: "00:00" };
  await page.route("**/api/v1/settings", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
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
          roots: [],
          quietHours: savedQuietHours,
          dreamSchedule: { enabled: false, intervalHours: 24, lookbackDays: 7, batchLimit: 5 },
          latestScheduledRun: null,
          activeDreamRun: null,
          updatedAt: null
        })
      });
      return;
    }
    const body = route.request().postDataJSON() as { quietHours: typeof savedQuietHours };
    savedQuietHours = body.quietHours;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ saved: { quietHours: body.quietHours }, warning })
    });
  });

  await page.goto("/settings");
  await page.getByLabel("Enable quiet hours").check();
  await page.getByRole("button", { name: "Save quiet hours" }).click();
  await expect(page.getByText(warning)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Directories", exact: true })).toBeVisible();
});

test("models page sorts installed models and saves roles per role with enabled toggle", async ({ page }) => {
  const installed = [
    {
      name: "zeta:latest",
      sizeBytes: 1024 ** 3,
      modifiedAt: "2026-12-21T00:00:00.000Z",
      capabilities: ["completion"],
      contextLength: 8192,
      parameterSize: "3B",
      quantization: "Q4_K_M"
    },
    {
      name: "embed:latest",
      sizeBytes: 1024 ** 3,
      modifiedAt: "2026-12-21T00:00:00.000Z",
      capabilities: ["embedding"],
      contextLength: 8192,
      parameterSize: "1B",
      quantization: "Q4_K_M"
    },
    {
      name: "beta:latest",
      sizeBytes: 1024 ** 3,
      modifiedAt: "2026-12-21T00:00:00.000Z",
      capabilities: ["completion", "tools"],
      contextLength: 8192,
      parameterSize: "8B",
      quantization: "Q4_K_M"
    },
    {
      name: "alpha:latest",
      sizeBytes: 1024 ** 3,
      modifiedAt: "2026-12-21T00:00:00.000Z",
      capabilities: ["completion", "tools"],
      contextLength: 8192,
      parameterSize: "7B",
      quantization: "Q4_K_M"
    }
  ];
  const putBodies: Array<{
    roles: Array<{ role: string; modelName: string | null; enabled: boolean }>;
  }> = [];
  await page.route(/\/api\/v1\/models(?:\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(installed) })
  );
  await page.route(/\/api\/v1\/models\/roles(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { role: "primary", modelName: "legacy:latest", enabled: true, requiredCapabilities: ["completion", "tools"] },
          { role: "fast", modelName: "beta:latest", enabled: false, requiredCapabilities: ["completion"] },
          { role: "memory", modelName: null, enabled: true, requiredCapabilities: ["completion"] },
          { role: "embedding", modelName: "embed:latest", enabled: true, requiredCapabilities: ["embedding"] },
          { role: "vision", modelName: null, enabled: true, requiredCapabilities: ["vision"] }
        ])
      });
      return;
    }
    const body = route.request().postDataJSON() as (typeof putBodies)[number];
    putBodies.push(body);
    if (body.roles.some((role) => role.role === "primary")) {
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "MODEL_CAPABILITY_MISMATCH", message: "Selected model does not satisfy the primary role capabilities." }
        })
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        body.roles.map((role) => ({
          ...role,
          requiredCapabilities:
            role.role === "primary"
              ? ["completion", "tools"]
              : role.role === "embedding"
                ? ["embedding"]
                : role.role === "vision"
                  ? ["vision"]
                  : ["completion"]
        }))
      )
    });
  });
  await page.route(/\/api\/v1\/models\/ps(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        models: [],
        totalSizeBytes: 0,
        totalVramBytes: 0,
        systemMemoryBytes: 16 * 1024 ** 3,
        pressure: "low",
        warnings: []
      })
    })
  );
  await page.route(/\/api\/v1\/status(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ollamaReachable: true,
        workerOnline: true,
        databaseReady: true,
        models: installed,
        roles: [],
        missingRoles: ["primary"]
      })
    })
  );

  await page.goto("/models");
  const installedSection = page.locator('section[aria-labelledby="installed-heading"]');
  await expect(installedSection.locator(".model-item-head strong")).toHaveText([
    "alpha:latest",
    "beta:latest",
    "embed:latest",
    "zeta:latest"
  ]);

  const primarySelect = page.getByRole("combobox", { name: "Primary agent model" });
  await expect(primarySelect).toHaveValue("legacy:latest");
  await expect(primarySelect.locator('option[value="legacy:latest"]')).toHaveText("legacy:latest (incompatible)");

  const fastToggle = page.getByRole("checkbox", { name: "Enable Fast model" });
  const fastSelect = page.getByRole("combobox", { name: "Fast model" });
  await expect(fastToggle).not.toBeChecked();
  await fastSelect.selectOption("alpha:latest");
  await expect(fastToggle).not.toBeChecked();
  await page.getByRole("button", { name: "Save Fast model" }).click();
  const rolesSection = page.locator('section[aria-labelledby="roles-heading"]');
  await expect(rolesSection.getByText("Fast model saved.")).toBeVisible();
  expect(putBodies[0]).toEqual({ roles: [{ role: "fast", modelName: "alpha:latest", enabled: false }] });

  await fastToggle.check();
  await page.getByRole("button", { name: "Save Fast model" }).click();
  await expect.poll(() => putBodies.length).toBe(2);
  expect(putBodies[1]).toEqual({ roles: [{ role: "fast", modelName: "alpha:latest", enabled: true }] });
});

test("model role save errors stay scoped to the role and preserve edits", async ({ page }) => {
  await page.route(/\/api\/v1\/models(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          name: "beta:latest",
          sizeBytes: 1024 ** 3,
          modifiedAt: "2026-12-21T00:00:00.000Z",
          capabilities: ["completion", "tools"],
          contextLength: 8192,
          parameterSize: "8B",
          quantization: "Q4_K_M"
        }
      ])
    })
  );
  await page.route(/\/api\/v1\/models\/roles(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { role: "primary", modelName: "legacy:latest", enabled: true, requiredCapabilities: ["completion", "tools"] }
        ])
      });
      return;
    }
    await route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "MODEL_CAPABILITY_MISMATCH", message: "Selected model does not satisfy the primary role capabilities." }
      })
    });
  });
  await page.route(/\/api\/v1\/models\/ps(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        models: [],
        totalSizeBytes: 0,
        totalVramBytes: 0,
        systemMemoryBytes: 16 * 1024 ** 3,
        pressure: "low",
        warnings: []
      })
    })
  );
  await page.route(/\/api\/v1\/status(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ollamaReachable: true,
        workerOnline: true,
        databaseReady: true,
        models: [],
        roles: [],
        missingRoles: ["primary"]
      })
    })
  );

  await page.goto("/models");
  const rolesSection = page.locator('section[aria-labelledby="roles-heading"]');
  await page.getByRole("button", { name: "Save Primary agent model" }).click();
  await expect(rolesSection.getByRole("alert")).toContainText(
    "Selected model does not satisfy the primary role capabilities."
  );
  await expect(page.getByRole("checkbox", { name: "Enable Primary agent model" })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Primary agent model" })).toHaveValue("legacy:latest");
});

test("command center keeps working sections when one source fails", async ({ page }) => {
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Status source is offline." } }) })
  );
  await page.route(/\/api\/v1\/tasks\?status=/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [] }) })
  );
  await page.route("**/api/v1/proactivity/reminders", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/v1/proactivity/notifications", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ id: "n1", severity: "INFO", title: "Unread alert", message: "Check this", read: false, createdAt: "2026-12-21T12:00:00.000Z" }])
    })
  );
  await page.route("**/api/v1/memory/dream/schedule", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ latestScheduledRun: null, activeRun: null }) })
  );

  await page.goto("/command-center");

  const health = page.locator('section[aria-labelledby="health-heading"]');
  await expect(health.getByRole("alert")).toContainText("Status source is offline.");
  const notifications = page.locator('section[aria-labelledby="notifications-heading"]');
  await expect(notifications.getByText("Unread alert")).toBeVisible();
  const tasks = page.locator('section[aria-labelledby="tasks-heading"]');
  await expect(tasks.getByText("No active tasks.")).toBeVisible();
});

test("command center surfaces a failed mark-read and clears it after a successful retry", async ({ page }) => {
  let failPut = true;
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Status unavailable." } }) })
  );
  await page.route(/\/api\/v1\/tasks\?status=/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [] }) })
  );
  await page.route("**/api/v1/proactivity/reminders", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/v1/proactivity/notifications", async (route) => {
    if (route.request().method() === "PUT") {
      if (failPut) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Could not mark read." } }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "n1", read: true }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ id: "n1", severity: "INFO", title: "Unread alert", message: "Check this", read: false, createdAt: "2026-12-21T12:00:00.000Z" }])
    });
  });
  await page.route("**/api/v1/memory/dream/schedule", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ latestScheduledRun: null, activeRun: null }) })
  );

  await page.goto("/command-center");
  const notifications = page.locator('section[aria-labelledby="notifications-heading"]');
  await expect(notifications.getByText("Unread alert")).toBeVisible();

  await notifications.getByRole("button", { name: "Mark read" }).click();
  await expect(notifications.getByRole("alert")).toContainText("Could not mark read.");
  await expect(notifications.getByRole("button", { name: "Mark read" })).toBeEnabled();
  await expect(notifications.getByText("Unread alert")).toBeVisible();

  failPut = false;
  await notifications.getByRole("button", { name: "Mark read" }).click();
  await expect(notifications.getByRole("alert")).toHaveCount(0);
  await expect(notifications.getByText("Unread alert")).toHaveCount(0);
  await expect(notifications.getByText("No unread notifications.")).toBeVisible();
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

test("command center composer creates a conversation and opens the deep-linked reply", async ({ page }) => {
  const chatId = "composer-chat";
  const now = "2026-12-21T12:00:00.000Z";
  const userMessage = { id: "composer-user", conversationId: chatId, role: "USER", content: "Summarize status", createdAt: now };
  const assistantMessage = { id: "composer-assistant", conversationId: chatId, role: "ASSISTANT", content: "Composer answer", createdAt: now };
  let posted = false;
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
        body: JSON.stringify({ id: chatId, title: "New conversation", pinned: false, updatedAt: now, active: false, _count: { messages: 0 } })
      });
      return;
    }
    if (url.pathname === "/api/v1/conversations" && request.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([{ id: chatId, title: "New conversation", pinned: false, updatedAt: now, active: true, _count: { messages: 1 } }])
      });
      return;
    }
    if (url.pathname === `/api/v1/conversations/${chatId}/messages` && request.method() === "POST") {
      posted = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "run-composer" }) });
      return;
    }
    if (url.pathname === `/api/v1/conversations/${chatId}` && request.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: chatId,
          title: "New conversation",
          pinned: false,
          createdAt: now,
          updatedAt: now,
          messages: [userMessage],
          runs: [{ id: "run-composer" }],
          active: true
        })
      });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/v1/runs/run-composer/events", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: `event: update\ndata: ${JSON.stringify({ id: "run-composer", status: "completed", error: null, messages: [userMessage, assistantMessage] })}\n\n`
    })
  );

  await page.goto("/command-center");
  await page.getByLabel("Ask FUSE anything").fill("Summarize status");
  await page.getByRole("button", { name: "Send to chat" }).click();

  await expect(page).toHaveURL(new RegExp(`\\?conversation=${chatId}`));
  await expect(page.getByText("Composer answer")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message FUSE" })).toBeEnabled();
  expect(posted).toBe(true);
});

test("command center composer keeps the created conversation link when sending fails", async ({ page }) => {
  const chatId = "partial-chat";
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
        body: JSON.stringify({ id: chatId, title: "New conversation", pinned: false, updatedAt: "2026-12-21T12:00:00.000Z", active: false, _count: { messages: 0 } })
      });
      return;
    }
    if (url.pathname === `/api/v1/conversations/${chatId}/messages` && request.method() === "POST") {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Message send failed." } }) });
      return;
    }
    await route.continue();
  });

  await page.goto("/command-center");
  await page.getByLabel("Ask FUSE anything").fill("Need help");
  await page.getByRole("button", { name: "Send to chat" }).click();

  const alert = page.locator(".command-composer-error");
  await expect(alert).toContainText("Message send failed.");
  await expect(alert.getByRole("link", { name: "Open the conversation" })).toHaveAttribute("href", `/?conversation=${chatId}`);
  await expect(page.getByRole("button", { name: "Send to chat" })).toBeEnabled();
  await expect(page.getByLabel("Ask FUSE anything")).toHaveValue("Need help");
});

test("command center polls while visible and refreshes when visible again", async ({ page }) => {
  await page.clock.install();
  let statusCalls = 0;
  await page.route("**/api/v1/status", async (route) => {
    statusCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ollamaReachable: true,
        models: [],
        missingRoles: [],
        memoryReady: true,
        workspaceReady: true,
        workerOnline: true,
        databaseReady: true,
        memoryFileCount: 0,
        recentAudit: []
      })
    });
  });
  await page.route(/\/api\/v1\/tasks\?status=/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tasks: [] }) })
  );
  await page.route("**/api/v1/proactivity/reminders", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/v1/proactivity/notifications", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/v1/memory/dream/schedule", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ latestScheduledRun: null, activeRun: null }) })
  );

  await page.goto("/command-center");
  await expect(page.getByRole("heading", { name: "System health" })).toBeVisible();
  await expect.poll(() => statusCalls).toBeGreaterThan(0);
  const initialCalls = statusCalls;

  await page.clock.fastForward(10_000);
  await expect.poll(() => statusCalls).toBeGreaterThan(initialCalls);
  const afterPoll = statusCalls;

  await page.evaluate(() => {
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    (window as unknown as { __setHidden: (value: boolean) => void }).__setHidden = (value) => { hidden = value; };
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(100);
  expect(statusCalls).toBe(afterPoll);

  await page.evaluate(() => {
    (window as unknown as { __setHidden: (value: boolean) => void }).__setHidden(false);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => statusCalls).toBeGreaterThan(afterPoll);
});
