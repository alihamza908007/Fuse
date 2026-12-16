import { describe, expect, it } from "vitest";
import {
  configFromRow,
  hashMcpConfig,
  mergeSecretInput,
  redactSecretsInText,
  validateHttpUrl,
  validateMcpInput,
  verifyPreviewToken
} from "./config";

const baseRow = {
  id: "s1",
  slug: "server",
  name: "Server",
  transport: "STDIO" as const,
  command: "node",
  args: ["server.js"],
  env: { TOKEN: "super-secret" },
  url: null,
  headers: null,
  enabled: false,
  authorizedAt: null,
  allowPrivateNetwork: false,
  revision: 0,
  configHash: "hash",
  toolsComplete: false,
  status: "UNKNOWN" as const,
  lastError: null,
  lastCheckedAt: null
};

describe("MCP config", () => {
  it("hashes configs deterministically regardless of key order", () => {
    const first = hashMcpConfig({
      transport: "HTTP",
      command: null,
      args: [],
      env: {},
      url: "https://example.com/mcp",
      headers: { B: "2", A: "1" },
      allowPrivateNetwork: false
    });
    const second = hashMcpConfig({
      transport: "HTTP",
      command: null,
      args: [],
      env: {},
      url: "https://example.com/mcp",
      headers: { A: "1", B: "2" },
      allowPrivateNetwork: false
    });
    expect(first).toBe(second);
  });

  it("validates HTTP URL rules", () => {
    expect(validateHttpUrl("https://example.com/mcp").ok).toBe(true);
    expect(validateHttpUrl("http://127.0.0.1:8080/mcp").ok).toBe(true);
    expect(validateHttpUrl("http://example.com/mcp").ok).toBe(false);
    expect(validateHttpUrl("https://user:pass@example.com/mcp").ok).toBe(false);
    expect(validateHttpUrl("ftp://example.com").ok).toBe(false);
  });

  it("round-trips secrets safely: masked values never overwrite or create credentials", () => {
    const kept = mergeSecretInput({ TOKEN: "stored" }, { TOKEN: "<redacted>", NEW: "<redacted>" });
    expect(kept).toEqual({ TOKEN: "stored" });
    const replaced = mergeSecretInput({ TOKEN: "stored" }, { TOKEN: "new-value" });
    expect(replaced).toEqual({ TOKEN: "new-value" });
    const cleared = mergeSecretInput({ TOKEN: "stored" }, { TOKEN: "new" }, true);
    expect(cleared).toEqual({});
  });

  it("redacts configured secret values from text", () => {
    const config = configFromRow(baseRow);
    expect(redactSecretsInText("failed with super-secret in output", config)).toBe("failed with [redacted] in output");
  });

  it("validates server input and rejects missing command or URL", () => {
    expect(validateMcpInput({ name: "x", transport: "STDIO", command: "" }).ok).toBe(false);
    expect(validateMcpInput({ name: "x", transport: "HTTP", url: "http://example.com" }).ok).toBe(false);
    const ok = validateMcpInput({ name: "x", transport: "STDIO", command: "node", args: ["a.js"] });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value?.command).toBe("node");
  });

  it("verifies preview tokens against their stored hash", () => {
    expect(verifyPreviewToken("token", null)).toBe(false);
  });
});
