import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "./logger";

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LOG_LEVEL;
});

describe("createLogger", () => {
  it("emits info, warn and error at the default level but suppresses debug", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const logger = createLogger("test");

    logger.debug("hidden detail");
    logger.info("visible info", { password: "hunter2", count: 2 });
    logger.warn("visible warn");
    logger.error("visible error");

    const stdout = out.mock.calls.map((call) => String(call[0])).join("");
    const stderr = err.mock.calls.map((call) => String(call[0])).join("");

    expect(stdout).toContain("visible info");
    expect(stdout).not.toContain("hidden detail");
    expect(stdout).toContain("REDACTED");
    expect(stdout).toContain('"count":2');
    expect(stderr).toContain("visible warn");
    expect(stderr).toContain("visible error");
  });

  it("suppresses messages below the configured LOG_LEVEL", () => {
    process.env.LOG_LEVEL = "warn";
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const logger = createLogger("test");

    logger.info("suppressed");
    logger.debug("suppressed");

    expect(out).not.toHaveBeenCalled();
  });
});
