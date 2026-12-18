import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type McpTransportKind = "STDIO" | "HTTP";

export interface McpConfigShape {
  transport: McpTransportKind;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  allowPrivateNetwork: boolean;
}

export interface McpServerRowLike {
  id: string;
  slug: string;
  name: string;
  transport: McpTransportKind;
  command: string | null;
  args: string[];
  env: unknown;
  url: string | null;
  headers: unknown;
  enabled: boolean;
  authorizedAt: Date | null;
  allowPrivateNetwork: boolean;
  revision: number;
  configHash: string;
  previewTokenHash?: string | null;
  previewRevision?: number | null;
  previewExpiresAt?: Date | null;
  toolsComplete: boolean;
  status: "UNKNOWN" | "TEST_SUCCEEDED" | "ERROR";
  lastError: string | null;
  lastCheckedAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
  tools?: McpToolRowLike[];
}

export interface McpToolRowLike {
  id: string;
  serverId: string;
  name: string;
  exposedName: string;
  description: string;
  inputSchema: unknown;
  enabled: boolean;
  exposable: boolean;
  blockedReason: string | null;
  definitionHash: string;
  permissionVersion: number;
  discoveredAt: Date;
}

export const REDACTED = "<redacted>";

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeSecretMap(value: unknown): Record<string, string> {
  if (!isPlainRecord(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" && key.trim().length > 0) result[key] = entry;
  }
  return result;
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalStringify(entry)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalStringify(entry)}`).join(",")}}`;
}

export function configFromRow(row: Pick<McpServerRowLike, "transport" | "command" | "args" | "env" | "url" | "headers" | "allowPrivateNetwork">): McpConfigShape {
  return {
    transport: row.transport,
    command: row.command,
    args: [...(row.args ?? [])],
    env: normalizeSecretMap(row.env),
    url: row.url,
    headers: normalizeSecretMap(row.headers),
    allowPrivateNetwork: row.allowPrivateNetwork
  };
}

export function hashMcpConfig(config: McpConfigShape): string {
  return createHash("sha256").update(canonicalStringify({
    transport: config.transport,
    command: config.command,
    args: config.args,
    env: Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b)),
    url: config.url,
    headers: Object.entries(config.headers).sort(([a], [b]) => a.localeCompare(b)),
    allowPrivateNetwork: config.allowPrivateNetwork
  })).digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function generatePreviewToken(): { token: string; hash: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    hash: sha256Hex(token),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000)
  };
}

export function verifyPreviewToken(token: string, expectedHash: string | null | undefined): boolean {
  if (!expectedHash) return false;
  const actual = Buffer.from(sha256Hex(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export interface UrlValidation {
  ok: boolean;
  reason?: string;
  url?: URL;
}

export function validateHttpUrl(raw: string): UrlValidation {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "URL is not valid." };
  }
  if (url.username || url.password) return { ok: false, reason: "Credentials in MCP URLs are not allowed." };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    return { ok: false, reason: "MCP HTTP URLs must use HTTPS (loopback HTTP is allowed)." };
  }
  if (!url.hostname) return { ok: false, reason: "URL must include a host." };
  return { ok: true, url };
}

export interface NormalizedMcpInput {
  name: string;
  transport: McpTransportKind;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  allowPrivateNetwork: boolean;
}

export interface InputValidation<T> {
  ok: boolean;
  reason?: string;
  value?: T;
}

export function validateMcpInput(input: {
  name?: string;
  transport?: string;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  clearEnv?: boolean;
  url?: string | null;
  headers?: Record<string, string>;
  clearHeaders?: boolean;
  allowPrivateNetwork?: boolean;
}, existing?: McpServerRowLike): InputValidation<NormalizedMcpInput> {
  const name = (input.name ?? existing?.name ?? "").trim();
  if (!name || name.length > 500) return { ok: false, reason: "Server name is required and must be at most 500 characters." };
  const transport = (input.transport ?? existing?.transport ?? "") as McpTransportKind;
  if (transport !== "STDIO" && transport !== "HTTP") return { ok: false, reason: "Transport must be STDIO or HTTP." };
  const allowPrivateNetwork = input.allowPrivateNetwork ?? existing?.allowPrivateNetwork ?? false;
  // A partial update (e.g. only env or headers) preserves the stored
  // transport fields unless the transport itself is being changed.
  const transportChanged = Boolean(existing && input.transport !== undefined && input.transport !== existing.transport);
  if (transport === "STDIO") {
    const command = (input.command ?? (transportChanged ? "" : (existing?.command ?? ""))).trim();
    if (!command || command.length > 1000) return { ok: false, reason: "STDIO servers require a command." };
    const args = input.args ?? (transportChanged ? [] : (existing?.args ?? []));
    if (!Array.isArray(args) || args.length > 100 || args.some((arg) => typeof arg !== "string" || arg.length > 500)) {
      return { ok: false, reason: "Arguments must be a list of at most 100 strings." };
    }
    const env = mergeSecretInput(
      normalizeSecretMap(existing?.env),
      input.env,
      Boolean(input.clearEnv) || transportChanged
    );
    return {
      ok: true,
      value: {
        name,
        transport,
        command,
        args: [...args],
        env,
        url: null,
        headers: {},
        allowPrivateNetwork
      }
    };
  }
  const rawUrl = (input.url ?? (transportChanged ? "" : (existing?.url ?? ""))).trim();
  const validated = validateHttpUrl(rawUrl);
  if (!validated.ok) return { ok: false, reason: validated.reason };
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.length > 500)) {
    return { ok: false, reason: "Arguments must be a list of strings." };
  }
  const headers = mergeSecretInput(
    normalizeSecretMap(existing?.headers),
    input.headers,
    Boolean(input.clearHeaders) || transportChanged
  );
  return {
    ok: true,
    value: {
      name,
      transport,
      command: null,
      args: [],
      env: {},
      url: validated.url!.toString(),
      headers,
      allowPrivateNetwork
    }
  };
}

/**
 * Merge newly entered secret values with stored ones. Omitted or "<redacted>"
 * values mean keep stored credentials; a masked placeholder never creates or
 * overwrites a credential. Explicit clear flags are handled by the caller.
 */
export function mergeSecretInput(
  existing: Record<string, string>,
  incoming: Record<string, string> | undefined,
  clear = false
): Record<string, string> {
  if (clear) return {};
  const result: Record<string, string> = { ...existing };
  if (!incoming) return result;
  for (const [rawKey, rawValue] of Object.entries(incoming)) {
    const key = rawKey.trim();
    if (!key || key.length > 200) continue;
    if (rawValue === REDACTED) continue;
    if (typeof rawValue !== "string" || rawValue.length > 20_000) continue;
    result[key] = rawValue;
  }
  return result;
}

export function maskSecretMap(map: Record<string, string>): Array<{ key: string; value: typeof REDACTED }> {
  return Object.keys(map)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, value: REDACTED }));
}

export function redactSecretsInText(text: string, config: Pick<McpConfigShape, "env" | "headers">): string {
  const values = [...Object.values(config.env), ...Object.values(config.headers)]
    .filter((value) => value.length >= 3)
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (const value of values) {
    result = result.split(value).join("[redacted]");
  }
  return result;
}

export function redactedServerForApi(row: McpServerRowLike): Record<string, unknown> {
  const config = configFromRow(row);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    transport: row.transport,
    command: row.command,
    args: [...row.args],
    env: maskSecretMap(config.env),
    url: row.url,
    headers: maskSecretMap(config.headers),
    enabled: row.enabled,
    authorizedAt: row.authorizedAt,
    allowPrivateNetwork: row.allowPrivateNetwork,
    status: row.status,
    lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt,
    toolsComplete: row.toolsComplete,
    tools: (row.tools ?? []).map((tool) => ({
      id: tool.id,
      serverId: tool.serverId,
      name: tool.name,
      exposedName: tool.exposedName,
      description: tool.description,
      inputSchema: tool.inputSchema,
      enabled: tool.enabled,
      exposable: tool.exposable,
      blockedReason: tool.blockedReason,
      definitionHash: tool.definitionHash,
      permissionVersion: tool.permissionVersion,
      discoveredAt: tool.discoveredAt
    }))
  };
}

export function redactedPreview(config: McpConfigShape): {
  transport: McpTransportKind;
  command: string | null;
  args: string[];
  env: Array<{ key: string; value: typeof REDACTED }>;
  url: string | null;
  headers: Array<{ key: string; value: typeof REDACTED }>;
  allowPrivateNetwork: boolean;
} {
  return {
    transport: config.transport,
    command: config.command,
    args: [...config.args],
    env: maskSecretMap(config.env),
    url: config.url,
    headers: maskSecretMap(config.headers),
    allowPrivateNetwork: config.allowPrivateNetwork
  };
}
