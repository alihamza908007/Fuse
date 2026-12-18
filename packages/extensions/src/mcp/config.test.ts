import { describe, expect, it } from "vitest";
import {
  configFromRow,
  hashMcpConfig,
  mergeSecretInput,
  redactSecretsInText,
  redactedServerForApi,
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

  it("preserves stored command/args on a partial env-only update of a STDIO server", () => {
    const result = validateMcpInput({ env: { TOKEN: "new-value" } }, baseRow as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value?.command).toBe("node");
      expect(result.value?.args).toEqual(["server.js"]);
      expect(result.value?.env).toEqual({ TOKEN: "new-value" });
      expect(result.value?.url).toBeNull();
      expect(result.value?.headers).toEqual({});
    }
  });

  it("preserves command/args when a repeated STDIO transport is sent without command/args", () => {
    const result = validateMcpInput({ transport: "STDIO", env: { TOKEN: "<redacted>" } }, baseRow as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value?.command).toBe("node");
      expect(result.value?.args).toEqual(["server.js"]);
      expect(result.value?.env).toEqual({ TOKEN: "super-secret" });
    }
  });

  it("preserves url/headers on a partial headers-only update of an HTTP server", () => {
    const httpRow = {
      ...baseRow,
      transport: "HTTP" as const,
      command: null,
      args: [],
      url: "https://example.com/mcp",
      headers: { "X-Api-Key": "stored" }
    };
    const result = validateMcpInput({ headers: { "X-Trace": "<redacted>" } }, httpRow as never);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value?.url).toBe("https://example.com/mcp");
      expect(result.value?.headers).toEqual({ "X-Api-Key": "stored" });
    }
  });

  it("preserves url when a repeated HTTP transport is sent without url", () => {
    const httpRow = {
      ...baseRow,
      transport: "HTTP" as const,
      command: null,
      args: [],
      url: "https://example.com/mcp",
      headers: {}
    };
    const result = validateMcpInput({ transport: "HTTP", headers: {} }, httpRow as never);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value?.url).toBe("https://example.com/mcp");
  });

  it("still requires command when the transport actually changes to STDIO without command", () => {
    const httpRow = {
      ...baseRow,
      transport: "HTTP" as const,
      command: null,
      args: [],
      url: "https://example.com/mcp",
      headers: {}
    };
    const result = validateMcpInput({ transport: "STDIO" }, httpRow as never);
    expect(result.ok).toBe(false);
  });

  it("redacts env/header values in API responses, showing only key names", () => {
    const row = {
      ...baseRow,
      env: { TOKEN: "super-secret", OTHER: "value" },
      headers: { "X-Api-Key": "k" }
    };
    const api = redactedServerForApi(row as never);
    expect(api.env).toEqual([
      { key: "OTHER", value: "<redacted>" },
      { key: "TOKEN", value: "<redacted>" }
    ]);
    expect(api.headers).toEqual([{ key: "X-Api-Key", value: "<redacted>" }]);
  });

  it("never lets a masked placeholder create a credential", () => {
    const kept = mergeSecretInput({ TOKEN: "stored" }, { NEW: "<redacted>" });
    expect(kept).toEqual({ TOKEN: "stored" });
    const replaced = mergeSecretInput({ TOKEN: "stored" }, { TOKEN: "brand-new" });
    expect(replaced).toEqual({ TOKEN: "brand-new" });
  });
});
