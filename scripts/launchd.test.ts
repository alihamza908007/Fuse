import { describe, expect, it, vi } from "vitest";
import { parseLaunchdArgs, renderWorkerPlist, runLaunchdCli, type LaunchdConfig } from "./launchd";

const baseConfig: LaunchdConfig = {
  repoRoot: "/Users/test/Fuse",
  nodePath: "/opt/homebrew/bin/node",
  pnpmPath: "/opt/homebrew/bin/pnpm",
  logDir: "/Users/test/Library/Logs/Fuse"
};

describe("launchd worker plist", () => {
  it("renders default label, zsh command, logs, and keep-alive keys", () => {
    const plist = renderWorkerPlist(baseConfig);
    expect(plist).toContain("<key>Label</key>\n  <string>com.fuse.worker</string>");
    expect(plist).toContain("<string>/bin/zsh</string>");
    expect(plist).toContain("<string>-lc</string>");
    expect(plist).toContain("<string>cd &apos;/Users/test/Fuse&apos; &amp;&amp; exec &apos;/opt/homebrew/bin/pnpm&apos; dev:worker</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(plist).toContain("<string>/Users/test/Library/Logs/Fuse/fuse-worker.out.log</string>");
    expect(plist).toContain("<string>/Users/test/Library/Logs/Fuse/fuse-worker.err.log</string>");
    expect(plist).toContain("<key>PATH</key>");
    expect(plist).toContain("/opt/homebrew/bin:");
  });

  it("escapes XML characters and single quotes in paths and PATH", () => {
    const plist = renderWorkerPlist({
      repoRoot: "/tmp/a&b<c>\"d'e/Fuse",
      nodePath: "/opt/node/bin/node",
      pnpmPath: "/opt/pnpm/bin/pnpm",
      logDir: "/tmp/logs&more",
      label: "com.fuse.custom",
      pathEnv: "/custom/bin&/usr/bin"
    });
    expect(plist).toContain("<string>com.fuse.custom</string>");
    expect(plist).toContain("/tmp/a&amp;b&lt;c&gt;&quot;d&apos;e/Fuse");
    expect(plist).toContain("/tmp/logs&amp;more/fuse-worker.out.log");
    expect(plist).toContain("<string>/custom/bin&amp;/usr/bin</string>");
    const commandLine = plist.split("\n").find((line) => line.includes("dev:worker"));
    expect(commandLine).toContain("&apos;/tmp/a&amp;b&lt;c&gt;&quot;d&apos;\\&apos;&apos;e/Fuse&apos;");
  });

  it("uses a custom label when provided and rejects unsafe labels", () => {
    const plist = renderWorkerPlist({ ...baseConfig, label: "com.example.worker" });
    expect(plist).toContain("<string>com.example.worker</string>");
    expect(plist).not.toContain("com.fuse.worker");
    for (const label of ["../escape", "com/fuse", "com fuse", "<xml>"]) {
      expect(() => renderWorkerPlist({ ...baseConfig, label })).toThrow(/label is invalid/i);
    }
  });
});

describe("launchd argument parsing", () => {
  it("prints by default", () => {
    expect(parseLaunchdArgs([])).toEqual({ install: false, load: false, print: true });
  });

  it("parses --install, --load, and --print", () => {
    expect(parseLaunchdArgs(["--install"])).toEqual({ install: true, load: false, print: false });
    expect(parseLaunchdArgs(["--install", "--load"])).toEqual({ install: true, load: true, print: false });
    expect(parseLaunchdArgs(["--print"])).toEqual({ install: false, load: false, print: true });
  });

  it("rejects --load without --install and unknown flags", () => {
    expect(() => parseLaunchdArgs(["--load"])).toThrow(/requires --install/i);
    expect(() => parseLaunchdArgs(["--bogus"])).toThrow(/unknown/i);
  });
});

describe("launchd CLI", () => {
  it("prints the plist by default without writing files or calling launchctl", async () => {
    const writeFile = vi.fn();
    const mkdir = vi.fn();
    const runLaunchctl = vi.fn();
    const stdout = vi.fn();
    const result = await runLaunchdCli([], { homeDir: "/tmp/home", config: baseConfig, writeFile, mkdir, runLaunchctl, stdout });
    expect(result.printed).toContain("<plist version=\"1.0\">");
    expect(writeFile).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(runLaunchctl).not.toHaveBeenCalled();
  });

  it("installs without loading unless --load is passed", async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const mkdir = vi.fn().mockResolvedValue(undefined);
    const runLaunchctl = vi.fn();
    const stdout = vi.fn();
    const config = { ...baseConfig, label: "com.fuse.test" };
    const installed = await runLaunchdCli(["--install"], {
      homeDir: "/tmp/home",
      config,
      writeFile,
      mkdir,
      runLaunchctl,
      stdout
    });
    const expectedPath = "/tmp/home/Library/LaunchAgents/com.fuse.test.plist";
    expect(installed.plistPath).toBe(expectedPath);
    expect(mkdir).toHaveBeenCalledWith("/Users/test/Library/Logs/Fuse", { recursive: true });
    expect(mkdir).toHaveBeenCalledWith("/tmp/home/Library/LaunchAgents", { recursive: true });
    expect(writeFile).toHaveBeenCalledWith(expectedPath, expect.stringContaining("com.fuse.test"));
    expect(runLaunchctl).not.toHaveBeenCalled();
    expect(installed.loaded).toBe(false);

    const loaded = await runLaunchdCli(["--install", "--load"], {
      homeDir: "/tmp/home",
      config,
      writeFile,
      mkdir,
      runLaunchctl,
      stdout
    });
    expect(runLaunchctl).toHaveBeenCalledWith(expectedPath);
    expect(loaded.loaded).toBe(true);
  });
});
