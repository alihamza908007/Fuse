import { describe, expect, it } from "vitest";
import { buildChildEnv } from "./transport";

describe("MCP stdio environment allowlist", () => {
  it("passes only baseline keys plus explicitly configured variables", () => {
    const base = {
      PATH: "/usr/bin",
      HOME: "/home/user",
      USER: "user",
      LANG: "en_US.UTF-8",
      TERM: "xterm",
      DATABASE_URL: "postgresql://secret",
      NODE_OPTIONS: "--require evil",
      HTTP_PROXY: "http://proxy",
      HTTPS_PROXY: "http://proxy",
      npm_config_proxy: "http://proxy"
    } as unknown as NodeJS.ProcessEnv;

    const env = buildChildEnv({ APP_TOKEN: "configured" }, base);
    expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/user", USER: "user", LANG: "en_US.UTF-8", TERM: "xterm", APP_TOKEN: "configured" });
    for (const forbidden of ["DATABASE_URL", "NODE_OPTIONS", "HTTP_PROXY", "HTTPS_PROXY", "npm_config_proxy"]) {
      expect(env).not.toHaveProperty(forbidden);
    }
  });

  it("never lets an empty configured key create an inherited variable", () => {
    const env = buildChildEnv({ "  ": "value", "": "value" }, { PATH: "/bin" } as NodeJS.ProcessEnv);
    expect(env).toEqual({ PATH: "/bin" });
  });
});
