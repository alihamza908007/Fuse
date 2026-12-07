import { describe, it, expect } from "vitest";
import { createLogger } from "@fuse/observability";

describe("worker heartbeat", () => {
  it("createLogger returns a logger object with expected methods", () => {
    const logger = createLogger("test-worker");
    expect(logger).toHaveProperty("info");
    expect(logger).toHaveProperty("debug");
    expect(logger).toHaveProperty("warn");
    expect(logger).toHaveProperty("error");
    expect(logger).toHaveProperty("child");
  });

  it("logger child creates a new logger with combined options", () => {
    const parent = createLogger("parent");
    const child = parent.child({ level: "debug" });
    expect(child).toBeDefined();
  });
});