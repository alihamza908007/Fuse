import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue("job-1") }));
vi.mock("../../apps/web/src/lib/queue", () => ({ getBoss: vi.fn().mockResolvedValue({ send }) }));

import { db } from "../../packages/database/src";
import { shutdownMcpClients } from "../../packages/extensions/src";
import { GET as listServers, POST as createServer } from "../../apps/web/src/app/api/v1/mcp/servers/route";
import { PATCH as patchServer, DELETE as deleteServerRoute } from "../../apps/web/src/app/api/v1/mcp/servers/[id]/route";
import { POST as previewRoute } from "../../apps/web/src/app/api/v1/mcp/servers/[id]/preview/route";
import { POST as authorizeRoute } from "../../apps/web/src/app/api/v1/mcp/servers/[id]/authorize/route";
import { POST as testRoute } from "../../apps/web/src/app/api/v1/mcp/servers/[id]/test/route";
import { PATCH as patchTool } from "../../apps/web/src/app/api/v1/mcp/tools/[id]/route";

const ORIGIN = "http://127.0.0.1:3210";

function request(path: string, method: string, body?: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin, host: "127.0.0.1:3210", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function createStdio(overrides: Record<string, unknown> = {}) {
  const response = await createServer(request("/api/v1/mcp/servers", "POST", {
    name: "Fixture server",
    transport: "STDIO",
    command: "node",
    args: ["server.js"],
    env: { TOKEN: "super-secret-value" },
    ...overrides
  }));
  const body = (await response.json()) as { server: { id: string; slug: string; name: string; authorizedAt: string | null; enabled: boolean } };
  return { response, server: body.server };
}

async function authorize(serverId: string) {
  const preview = await previewRoute(
    request(`/api/v1/mcp/servers/${serverId}/preview`, "POST"),
    params(serverId)
  );
  const previewBody = (await preview.json()) as { previewToken: string };
  return authorizeRoute(
    request(`/api/v1/mcp/servers/${serverId}/authorize`, "POST", { confirm: true, previewToken: previewBody.previewToken }),
    params(serverId)
  );
}

beforeEach(async () => {
  await db.mcpServer.deleteMany();
  await db.auditEvent.deleteMany();
  send.mockClear();
});

afterAll(async () => {
  await shutdownMcpClients();
  await db.$disconnect();
});

describe("MCP server APIs", () => {
  it("rejects cross-origin mutations and writes nothing", async () => {
    const response = await createServer(request("/api/v1/mcp/servers", "POST", {
      name: "Evil",
      transport: "STDIO",
      command: "node"
    }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await db.mcpServer.count()).toBe(0);
  });

  it("validates the request body", async () => {
    const response = await createServer(request("/api/v1/mcp/servers", "POST", {
      name: "No command",
      transport: "STDIO"
    }));
    expect(response.status).toBe(422);
    expect(await db.mcpServer.count()).toBe(0);
  });

  it("creates a disabled, unauthorised server that contacts nothing", async () => {
    const { response, server } = await createStdio();
    expect(response.status).toBe(201);
    expect(server.enabled).toBe(false);
    expect(server.authorizedAt).toBeNull();
    expect(await db.mcpTool.count()).toBe(0);
    const created = await db.auditEvent.findFirst({ where: { action: "mcp_server_created" } });
    expect(created).not.toBeNull();
  });

  it("never returns stored secrets or the config hash", async () => {
    const { server } = await createStdio();
    const response = await listServers();
    const text = await response.text();
    expect(text).not.toContain("super-secret-value");
    expect(text).not.toContain("configHash");
    const body = JSON.parse(text) as { servers: Array<{ id: string; env: Array<{ key: string; value?: string }> }> };
    const listed = body.servers.find((entry) => entry.id === server.id);
    expect(listed?.env).toEqual([{ key: "TOKEN", value: "<redacted>" }]);
  });

  it("issues a preview token and rejects stale or forged tokens", async () => {
    const { server } = await createStdio();
    const preview = await previewRoute(request(`/api/v1/mcp/servers/${server.id}/preview`, "POST"), params(server.id));
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as { previewToken: string; config: { env: Array<{ key: string; value?: string }> } };
    expect(previewBody.previewToken.length).toBeGreaterThan(20);
    expect(previewBody.config.env).toEqual([{ key: "TOKEN", value: "<redacted>" }]);

    const forged = await authorizeRoute(
      request(`/api/v1/mcp/servers/${server.id}/authorize`, "POST", { confirm: true, previewToken: "forged-token" }),
      params(server.id)
    );
    expect(forged.status).toBe(409);
    expect(await forged.json()).toMatchObject({ error: { code: "PREVIEW_EXPIRED_OR_STALE" } });

    const valid = await authorize(server.id);
    expect(valid.status).toBe(200);
    const body = (await valid.json()) as { server: { authorizedAt: string | null } };
    expect(body.server.authorizedAt).not.toBeNull();
  });

  it("requires authorisation before testing or enabling", async () => {
    const { server } = await createStdio();
    const test = await testRoute(request(`/api/v1/mcp/servers/${server.id}/test`, "POST"), params(server.id));
    expect(test.status).toBe(409);
    expect(await test.json()).toMatchObject({ error: { code: "AUTHORIZATION_REQUIRED" } });
    expect(send).not.toHaveBeenCalled();

    const enable = await patchServer(
      request(`/api/v1/mcp/servers/${server.id}`, "PATCH", { enabled: true }),
      params(server.id)
    );
    expect(enable.status).toBe(409);
    expect(await enable.json()).toMatchObject({ error: { code: "AUTHORIZATION_REQUIRED" } });
  });

  it("queues a test with the authorised revision and config hash", async () => {
    const { server } = await createStdio();
    expect((await authorize(server.id)).status).toBe(200);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });

    const response = await testRoute(request(`/api/v1/mcp/servers/${server.id}/test`, "POST"), params(server.id));
    expect(response.status).toBe(202);
    expect(send).toHaveBeenCalledWith(
      "extensions",
      expect.objectContaining({
        kind: "mcp_test",
        serverId: server.id,
        revision: row.revision,
        configHash: row.configHash
      }),
      expect.objectContaining({ singletonKey: expect.any(String) })
    );
  });

  it("enables the server only with current authorisation", async () => {
    const { server } = await createStdio();
    expect((await authorize(server.id)).status).toBe(200);
    const response = await patchServer(
      request(`/api/v1/mcp/servers/${server.id}`, "PATCH", { enabled: true }),
      params(server.id)
    );
    expect(response.status).toBe(200);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(row.enabled).toBe(true);
  });

  it("a config change revokes authorisation and every tool grant", async () => {
    const { server } = await createStdio();
    expect((await authorize(server.id)).status).toBe(200);
    const tool = await db.mcpTool.create({
      data: {
        serverId: server.id,
        name: "echo",
        exposedName: `mcp__${server.slug}__echo`,
        description: "Echo",
        inputSchema: { type: "object", properties: {} },
        enabled: true,
        exposable: true,
        definitionHash: "hash-1"
      }
    });
    send.mockClear();

    const response = await patchServer(
      request(`/api/v1/mcp/servers/${server.id}`, "PATCH", {
        name: server.name,
        transport: "STDIO",
        command: "node-v2",
        args: ["server.js"]
      }),
      params(server.id)
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { server: { authorizedAt: string | null; enabled: boolean } };
    expect(body.server.authorizedAt).toBeNull();
    expect(body.server.enabled).toBe(false);

    const updatedTool = await db.mcpTool.findUniqueOrThrow({ where: { id: tool.id } });
    expect(updatedTool.enabled).toBe(false);
    expect(updatedTool.permissionVersion).toBe(1);

    const actions = (await db.auditEvent.findMany()).map((event) => event.action);
    expect(actions).toContain("mcp_tool_grants_revoked");
    expect(actions).toContain("mcp_server_authorization_invalidated");
    expect(send).toHaveBeenCalledWith("extensions", expect.objectContaining({ kind: "mcp_invalidate", serverId: server.id }), expect.anything());
  });

  it("keeps stored credentials when the client echoes a masked value", async () => {
    const { server } = await createStdio();
    const response = await patchServer(
      request(`/api/v1/mcp/servers/${server.id}`, "PATCH", {
        name: server.name,
        transport: "STDIO",
        command: "node",
        args: ["server.js"],
        env: { TOKEN: "<redacted>" }
      }),
      params(server.id)
    );
    expect(response.status).toBe(200);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(row.env).toEqual({ TOKEN: "super-secret-value" });
  });

  it("gates tool enablement on server authorisation and exposability", async () => {
    const { server } = await createStdio();
    const tool = await db.mcpTool.create({
      data: {
        serverId: server.id,
        name: "echo",
        exposedName: `mcp__${server.slug}__echo`,
        description: "Echo",
        inputSchema: { type: "object", properties: {} },
        enabled: false,
        exposable: true,
        definitionHash: "hash-1"
      }
    });

    const unauthorised = await patchTool(
      request(`/api/v1/mcp/tools/${tool.id}`, "PATCH", { enabled: true }),
      params(tool.id)
    );
    expect(unauthorised.status).toBe(409);
    expect(await unauthorised.json()).toMatchObject({ error: { code: "AUTHORIZATION_REQUIRED" } });

    expect((await authorize(server.id)).status).toBe(200);
    await db.mcpTool.update({
      where: { id: tool.id },
      data: { exposable: false, blockedReason: "Schema uses an unsupported keyword." }
    });
    const blocked = await patchTool(
      request(`/api/v1/mcp/tools/${tool.id}`, "PATCH", { enabled: true }),
      params(tool.id)
    );
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({ error: { code: "MCP_TOOL_NOT_EXPOSABLE" } });

    await db.mcpTool.update({ where: { id: tool.id }, data: { exposable: true, blockedReason: null } });
    send.mockClear();
    const enabled = await patchTool(
      request(`/api/v1/mcp/tools/${tool.id}`, "PATCH", { enabled: true }),
      params(tool.id)
    );
    expect(enabled.status).toBe(200);
    const row = await db.mcpTool.findUniqueOrThrow({ where: { id: tool.id } });
    expect(row.enabled).toBe(true);
    expect(row.permissionVersion).toBe(1);
    expect(send).toHaveBeenCalledWith("extensions", expect.objectContaining({ kind: "mcp_invalidate", serverId: server.id }), expect.anything());
  });

  it("deletes a server and audits the deletion", async () => {
    const { server } = await createStdio();
    const response = await deleteServerRoute(
      request(`/api/v1/mcp/servers/${server.id}`, "DELETE"),
      params(server.id)
    );
    expect(response.status).toBe(200);
    expect(await db.mcpServer.count()).toBe(0);
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_server_deleted" } })).not.toBeNull();
  });
});
