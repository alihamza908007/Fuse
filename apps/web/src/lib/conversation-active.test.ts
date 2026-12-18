import { describe, expect, it } from "vitest";
import { ACTIVE_RUN_STALE_MS, isRunActive } from "./conversation-active";

const now = Date.now();

describe("isRunActive", () => {
  it("treats a missing run as inactive", () => {
    expect(isRunActive(undefined, now)).toBe(false);
  });

  it("treats queued runs as active", () => {
    expect(isRunActive({ status: "QUEUED", heartbeatAt: null }, now)).toBe(true);
  });

  it("treats a running run with a fresh heartbeat as active", () => {
    expect(isRunActive({ status: "RUNNING", heartbeatAt: new Date(now - ACTIVE_RUN_STALE_MS + 1_000) }, now)).toBe(true);
  });

  it("treats a stale or heartbeat-less running run as inactive", () => {
    expect(isRunActive({ status: "RUNNING", heartbeatAt: new Date(now - ACTIVE_RUN_STALE_MS - 1) }, now)).toBe(false);
    expect(isRunActive({ status: "RUNNING", heartbeatAt: null }, now)).toBe(false);
  });

  it("treats terminal statuses as inactive", () => {
    expect(isRunActive({ status: "COMPLETED", heartbeatAt: new Date(now) }, now)).toBe(false);
    expect(isRunActive({ status: "FAILED", heartbeatAt: new Date(now) }, now)).toBe(false);
    expect(isRunActive({ status: "CANCELLED", heartbeatAt: new Date(now) }, now)).toBe(false);
  });
});
