import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  baseURL: "http://127.0.0.1:3210",
  chromium: {
    args: ["--disable-web-security"], // needed for same-origin policy testing
  },
  webServer: {
    command: "pnpm --filter @fuse/web dev",
    url: "http://127.0.0.1:3210",
    reuseExistingServer: true,
  },
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    baseURL: "http://127.0.0.1:3210",
    trace: "on-first-retry",
  },
  reporter: ["list", "dot"],
  isGithubActions: !!process.env.GITHUB_ACTIONS,
});