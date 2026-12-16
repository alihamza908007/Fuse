import { describe, expect, it } from "vitest";
import { classifyIp, isBlockedIp } from "./ip";

describe("central IP policy", () => {
  it.each([
    ["10.0.0.1", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.20", "private"],
    ["100.64.0.1", "private"],
    ["100.127.255.254", "private"],
    ["127.0.0.1", "private"],
    ["::1", "private"],
    ["fc00::1", "private"],
    ["fd12:3456::1", "private"],
    ["8.8.8.8", "allow"],
    ["1.1.1.1", "allow"],
    ["2606:4700:4700::1111", "allow"]
  ] as const)("classifies %s as %s", (address, action) => {
    expect(classifyIp(address).action).toBe(action);
  });

  it.each([
    "169.254.169.254",
    "169.254.170.2",
    "169.254.1.1",
    "fd00:ec2::254",
    "100.100.100.200",
    "192.0.0.192",
    "0.0.0.0",
    "::",
    "224.0.0.1",
    "ff02::1",
    "255.255.255.255",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "2001:db8::1",
    "198.18.0.1",
    "198.19.0.1",
    "100::1",
    "2002:c000:0201::1",
    "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
    "64:ff9b::7f00:1",
    "fe80::1"
  ])("always blocks %s even with private-network acknowledgement", (address) => {
    expect(isBlockedIp(address, false).action).toBe("block");
    expect(isBlockedIp(address, true).action).toBe("block");
  });

  it("normalises IPv4-mapped and IPv4-compatible IPv6 forms before classification", () => {
    expect(classifyIp("::ffff:127.0.0.1").action).toBe("private");
    expect(classifyIp("::ffff:169.254.169.254").action).toBe("block");
    expect(classifyIp("::ffff:8.8.8.8").action).toBe("allow");
    expect(classifyIp("::127.0.0.1").action).toBe("private");
    expect(classifyIp("::169.254.169.254").action).toBe("block");
  });

  it("never allows private addresses without acknowledgement", () => {
    expect(isBlockedIp("127.0.0.1", false).action).toBe("block");
    expect(isBlockedIp("127.0.0.1", true).action).toBe("private");
    expect(isBlockedIp("10.1.2.3", false).action).toBe("block");
    expect(isBlockedIp("10.1.2.3", true).action).toBe("private");
  });

  it("blocks unparseable values", () => {
    expect(classifyIp("not-an-ip").action).toBe("block");
    expect(classifyIp("").action).toBe("block");
  });
});
