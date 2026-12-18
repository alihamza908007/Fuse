import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { configFromRow, redactSecretsInText, type McpServerRowLike } from "./config";
import { McpStdioTransport, createValidatedHttpFetch, type HttpTransportBundle } from "./transport";

export const MCP_INIT_TIMEOUT_MS = 20_000;
export const MCP_CALL_TIMEOUT_MS = 30_000;
export const MCP_CLOSE_TIMEOUT_MS = 10_000;
export const MCP_MAX_TOOLS_PER_SERVER = 24;
export const MCP_MAX_TOOLS_PER_RUN = 40;
export const MCP_MAX_SERVERS = 8;
export const MCP_MAX_INFLIGHT_PER_SERVER = 4;
export const MCP_MAX_INFLIGHT_TOTAL = 8;
export const MCP_MAX_LIVE_STDIO = 4;
export const MCP_MAX_DISCOVERY_PAGES = 20;
export const MCP_MAX_DISCOVERY_TOOLS = 500;

export interface McpDiscoveryTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpDiscoveryResult {
  tools: McpDiscoveryTool[];
  toolsComplete: boolean;
  pages: number;
  reason?: string;
}

export interface McpConnection {
  key: string;
  serverId: string;
  configHash: string;
  transport: "STDIO" | "HTTP";
  client: Client;
  stderrTail: () => string;
  close: () => Promise<void>;
}

interface CacheEntry {
  connection: McpConnection;
  serverId: string;
  configHash: string;
}

const cache = new Map<string, CacheEntry>();
let totalInFlight = 0;
/** In-flight call count per server id; the per-server cap is enforced here. */
const inFlightByServer = new Map<string, number>();
let liveStdio = 0;

function connectionKey(server: Pick<McpServerRowLike, "id" | "configHash">): string {
  return `${server.id}:${server.configHash}`;
}

function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out.`)), ms);
      timer.unref?.();
    })
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

export async function createMcpConnection(server: McpServerRowLike): Promise<McpConnection> {
  const config = configFromRow(server);
  if (config.transport === "STDIO") {
    if (liveStdio >= MCP_MAX_LIVE_STDIO) {
      throw new Error(`At most ${MCP_MAX_LIVE_STDIO} stdio MCP servers can run at once.`);
    }
    if (!config.command) throw new Error("STDIO server is missing a command.");
    const transport = new McpStdioTransport({ command: config.command, args: config.args, env: config.env });
    const client = new Client({ name: "fuse", version: "0.1.0" });
    liveStdio += 1;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      liveStdio = Math.max(0, liveStdio - 1);
      try { await withTimeout(client.close(), MCP_CLOSE_TIMEOUT_MS, "MCP close"); } catch { /* ignore */ }
      try { await transport.close(); } catch { /* ignore */ }
    };
    try {
      await withTimeout(client.connect(transport), MCP_INIT_TIMEOUT_MS, "MCP initialize");
    } catch (error) {
      await close();
      throw new Error(redactSecretsInText(error instanceof Error ? error.message : "MCP connection failed.", config));
    }
    return {
      key: connectionKey(server),
      serverId: server.id,
      configHash: server.configHash,
      transport: "STDIO",
      client,
      stderrTail: () => redactSecretsInText(transport.getStderrTail(), config),
      close
    };
  }

  if (!config.url) throw new Error("HTTP server is missing a URL.");
  let httpBundle: HttpTransportBundle | null = null;
  let client: Client | null = null;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { if (client) await withTimeout(client.close(), MCP_CLOSE_TIMEOUT_MS, "MCP close"); } catch { /* ignore */ }
    try { await httpBundle?.close(); } catch { /* ignore */ }
  };
  try {
    httpBundle = await createValidatedHttpFetch(config.url, config.allowPrivateNetwork, config.headers);
    const transport = new StreamableHTTPClientTransport(new URL(config.url), {
      fetch: httpBundle.fetch,
      requestInit: { headers: config.headers, redirect: "manual" },
      redirectPolicy: "same-origin"
    });
    client = new Client({ name: "fuse", version: "0.1.0" });
    await withTimeout(client.connect(transport), MCP_INIT_TIMEOUT_MS, "MCP initialize");
  } catch (error) {
    await close();
    throw new Error(redactSecretsInText(error instanceof Error ? error.message : "MCP connection failed.", config));
  }
  const activeClient = client;
  return {
    key: connectionKey(server),
    serverId: server.id,
    configHash: server.configHash,
    transport: "HTTP",
    client: activeClient,
    stderrTail: () => "",
    close
  };
}

export async function getOrCreateConnection(server: McpServerRowLike): Promise<McpConnection> {
  const key = connectionKey(server);
  const existing = cache.get(key);
  if (existing) return existing.connection;
  // Close stale connections for the same server id with a different config.
  for (const [cachedKey, entry] of cache) {
    if (entry.serverId === server.id && cachedKey !== key) {
      cache.delete(cachedKey);
      await entry.connection.close().catch(() => undefined);
    }
  }
  const connection = await createMcpConnection(server);
  const entry: CacheEntry = { connection, serverId: server.id, configHash: server.configHash };
  cache.set(key, entry);
  // A transport error or close drops the cached connection so the next call
  // may reconnect (one client per server per id + configHash).
  const loseConnection = () => {
    if (cache.get(key) === entry) cache.delete(key);
    void entry.connection.close().catch(() => undefined);
  };
  connection.client.onerror = () => loseConnection();
  connection.client.onclose = () => loseConnection();
  return connection;
}

export async function closeCachedConnection(key: string): Promise<void> {
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  await entry.connection.close().catch(() => undefined);
}

export async function invalidateMcpServer(serverId: string, _revision?: number): Promise<void> {
  void _revision;
  for (const [key, entry] of cache) {
    if (entry.serverId === serverId) {
      cache.delete(key);
      await entry.connection.close().catch(() => undefined);
    }
  }
}

export async function shutdownMcpClients(): Promise<void> {
  const entries = [...cache.values()];
  cache.clear();
  await Promise.allSettled(entries.map((entry) => entry.connection.close()));
}

export function activeMcpConnectionCount(): number {
  return cache.size;
}

export function acquireCallSlot(server: McpServerRowLike): () => void {
  const serverId = server.id;
  const serverCount = inFlightByServer.get(serverId) ?? 0;
  if (serverCount >= MCP_MAX_INFLIGHT_PER_SERVER) {
    throw new Error(`MCP server has reached its ${MCP_MAX_INFLIGHT_PER_SERVER} concurrent call limit.`);
  }
  if (totalInFlight >= MCP_MAX_INFLIGHT_TOTAL) {
    throw new Error(`The worker has reached its ${MCP_MAX_INFLIGHT_TOTAL} concurrent MCP call limit.`);
  }
  inFlightByServer.set(serverId, serverCount + 1);
  totalInFlight += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    totalInFlight = Math.max(0, totalInFlight - 1);
    const current = (inFlightByServer.get(serverId) ?? 1) - 1;
    if (current > 0) inFlightByServer.set(serverId, current);
    else inFlightByServer.delete(serverId);
  };
}

export async function listToolsPaginated(client: Client, signal?: AbortSignal): Promise<McpDiscoveryResult> {
  const tools: McpDiscoveryTool[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  let toolsComplete = true;
  let reason: string | undefined;
  while (pages < MCP_MAX_DISCOVERY_PAGES) {
    if (signal?.aborted) throw new Error("MCP tool discovery aborted.");
    const page = await client.listTools(cursor ? { cursor } : undefined, { signal, timeout: MCP_CALL_TIMEOUT_MS });
    pages += 1;
    for (const raw of page.tools ?? []) {
      if (tools.length >= MCP_MAX_DISCOVERY_TOOLS) {
        toolsComplete = false;
        reason = `Discovery exceeded ${MCP_MAX_DISCOVERY_TOOLS} tools; the listing is incomplete.`;
        break;
      }
      tools.push({
        name: String(raw.name),
        description: typeof raw.description === "string" ? raw.description : "",
        inputSchema: raw.inputSchema
      });
    }
    if (!toolsComplete) break;
    const nextCursor = typeof page.nextCursor === "string" && page.nextCursor.length > 0 ? page.nextCursor : undefined;
    if (!nextCursor) return { tools, toolsComplete: true, pages };
    if (seenCursors.has(nextCursor)) {
      toolsComplete = false;
      reason = "Discovery received a repeated pagination cursor; the listing is incomplete.";
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
    if (pages >= MCP_MAX_DISCOVERY_PAGES) {
      toolsComplete = false;
      reason = `Discovery stopped at ${MCP_MAX_DISCOVERY_PAGES} pages; the listing is incomplete.`;
    }
  }
  return { tools, toolsComplete, pages, reason };
}

export interface DiscoveredServerTools {
  result: McpDiscoveryResult;
  connection: McpConnection;
}

/** Open a short-lived connection, run paginated tools/list, and close it. */
export async function discoverToolsOnce(server: McpServerRowLike, signal?: AbortSignal): Promise<DiscoveredServerTools> {
  const connection = await createMcpConnection(server);
  try {
    const result = await listToolsPaginated(connection.client, signal);
    return { result, connection };
  } finally {
    await connection.close().catch(() => undefined);
  }
}

export function sanitizeServerError(error: unknown, server: Pick<McpServerRowLike, "transport" | "command" | "args" | "env" | "url" | "headers" | "allowPrivateNetwork">): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecretsInText(message, configFromRow(server)).slice(0, 1000);
}
