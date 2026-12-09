import { describe, expect, it } from "vitest";
import { isApprovalValid } from "./approvals";

describe("isApprovalValid", () => {
  it("never treats an expired APPROVED grant as valid", () => {
    expect(isApprovalValid({ status: "APPROVED", expiresAt: new Date("2026-01-01") }, new Date("2026-02-01"))).toBe(false);
  });

  it("treats a non-expiring APPROVED grant as valid", () => {
    expect(isApprovalValid({ status: "APPROVED", expiresAt: null }, new Date("2026-02-01"))).toBe(true);
  });

  it("requires an APPROVED status", () => {
    expect(isApprovalValid({ status: "PENDING", expiresAt: null }, new Date())).toBe(false);
    expect(isApprovalValid({ status: "REJECTED", expiresAt: null }, new Date())).toBe(false);
    expect(isApprovalValid({ status: "EXPIRED", expiresAt: null }, new Date())).toBe(false);
  });
});
