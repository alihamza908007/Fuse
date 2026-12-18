import { describe, expect, it, vi } from "vitest";

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => {
  class Client {
    transport: unknown;
    onerror?: (error: Error) => void;
    onclose?: () => void;
    constructor(options: unknown) { void options; }
    async connect(transport: unknown) {
      this.transport = transport;
    }
    async close() {}
  }
  return { Client };
});

import {
  acquireCallSlot,
  closeCachedConnection,
  getOrCreateConnection,
  activeMcpConnectionCount,
  MCP_MAX_INFLIGHT_PER_SERVER,
  MCP_MAX_INFLIGHT_TOTAL
} from "./client";

function stdioRow(id: string, configHash: string) {
  return {
    id,
    slug: id,
    name: id,
    transport: "STDIO" as const,
    command: "node",
    args: ["-e", "process.exit(0)"],
    env: {},
    url: null,
    headers: null,
    enabled: false,
    authorizedAt: null,
    allowPrivateNetwork: false,
    revision: 0,
    configHash,
    toolsComplete: false,
    status: "UNKNOWN" as const,
    lastError: null,
    lastCheckedAt: null
  };
}

describe("MCP connection cache and call slots", () => {
  it("caps in-flight calls per server and across the worker", () => {
    const release: Array<() => void> = [];
    for (let i = 0; i < MCP_MAX_INFLIGHT_PER_SERVER; i += 1) {
      release.push(acquireCallSlot({ id: "s1" } as never));
    }
    expect(() => acquireCallSlot({ id: "s1" } as never)).toThrow(/4 concurrent call limit/);
    for (const r of release) r();
    const totalRelease: Array<() => void> = [];
    for (let i = 0; i < MCP_MAX_INFLIGHT_TOTAL; i += 1) {
      totalRelease.push(acquireCallSlot({ id: `t${i}` } as never));
    }
    expect(() => acquireCallSlot({ id: "tx" } as never)).toThrow(/worker has reached its 8 concurrent MCP call limit/);
    for (const r of totalRelease) r();
  });

  it("caches one connection per id+configHash", async () => {
    const server = stdioRow("srv-cache", "hash-1");
    const first = await getOrCreateConnection(server);
    expect(first.key).toBe("srv-cache:hash-1");
    const second = await getOrCreateConnection(server);
    expect(second).toBe(first);
    expect(activeMcpConnectionCount()).toBe(1);
  });

  it("closes the stale connection for a server when a new configHash arrives", async () => {
    const before = activeMcpConnectionCount();
    const serverA = stdioRow("srv-stale", "hash-a");
    const first = await getOrCreateConnection(serverA);
    const serverB = stdioRow("srv-stale", "hash-b");
    const second = await getOrCreateConnection(serverB);
    expect(second).not.toBe(first);
    expect(activeMcpConnectionCount()).toBe(before + 1);
  });

  it("drops the cached connection on a transport error and reconnects on the next call", async () => {
    const server = stdioRow("srv-err", "hash-1");
    const before = activeMcpConnectionCount();
    const first = await getOrCreateConnection(server);
    const client = first.client as unknown as { onerror?: (error: Error) => void };
    expect(client.onerror).toBeTypeOf("function");
    client.onerror?.(new Error("transport error"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(activeMcpConnectionCount()).toBe(before);
    const second = await getOrCreateConnection(server);
    expect(second).not.toBe(first);
    expect(second.key).toBe("srv-err:hash-1");
  });

  it("closes a cached connection via closeCachedConnection", async () => {
    const server = stdioRow("srv-close", "hash-1");
    const before = activeMcpConnectionCount();
    await getOrCreateConnection(server);
    await closeCachedConnection(`${server.id}:${server.configHash}`);
    expect(activeMcpConnectionCount()).toBe(before);
  });
});
