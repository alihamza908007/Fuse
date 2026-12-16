import { randomUUID } from "node:crypto";
import { db, Prisma } from "@fuse/database";
import { slugify } from "../slug";
import {
  configFromRow,
  generatePreviewToken,
  hashMcpConfig,
  maskSecretMap,
  redactedPreview,
  redactedServerForApi,
  validateMcpInput,
  verifyPreviewToken,
  type McpConfigShape,
  type McpServerRowLike
} from "./config";
import { MCP_MAX_SERVERS } from "./client";

export class McpPermissionError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "McpPermissionError";
  }
}

type Tx = Prisma.TransactionClient;

interface AuditInput {
  actor: string;
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: unknown;
}

async function auditInTx(tx: Tx, input: AuditInput): Promise<void> {
  const data: Prisma.AuditEventUncheckedCreateInput = {
    actor: input.actor,
    action: input.action,
    targetType: input.targetType
  };
  if (input.targetId !== undefined) data.targetId = input.targetId;
  if (input.metadata !== undefined) data.metadata = input.metadata as Prisma.InputJsonValue;
  await tx.auditEvent.create({ data });
}

/** Serialize all permission mutations and admission on the parent server row. */
async function lockServerRow(tx: Tx, serverId: string): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "McpServer" WHERE "id" = ${serverId} FOR UPDATE`;
}

async function loadServerWithTools(tx: Tx | typeof db, serverId: string): Promise<(McpServerRowLike & { tools: McpServerRowLike["tools"] }) | null> {
  return (tx as Tx).mcpServer.findUnique({
    where: { id: serverId },
    include: { tools: { orderBy: { name: "asc" } } }
  }) as Promise<(McpServerRowLike & { tools: McpServerRowLike["tools"] }) | null>;
}

function normalizedToConfig(value: ReturnType<typeof validateMcpInput>["value"]): McpConfigShape {
  if (!value) throw new Error("Missing normalized MCP config.");
  return {
    transport: value.transport,
    command: value.command,
    args: value.args,
    env: value.env,
    url: value.url,
    headers: value.headers,
    allowPrivateNetwork: value.allowPrivateNetwork
  };
}

export interface McpCreateInput {
  name: string;
  transport: "STDIO" | "HTTP";
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  allowPrivateNetwork?: boolean;
}

export async function createMcpServer(input: McpCreateInput) {
  const validation = validateMcpInput(input);
  if (!validation.ok || !validation.value) {
    throw new McpPermissionError("INVALID_MCP_SERVER", 422, validation.reason ?? "Invalid MCP server configuration.");
  }
  const config = normalizedToConfig(validation.value);
  const configHash = hashMcpConfig(config);
  return db.$transaction(async (tx) => {
    const count = await tx.mcpServer.count();
    if (count >= MCP_MAX_SERVERS) {
      throw new McpPermissionError("MCP_SERVER_LIMIT", 422, `At most ${MCP_MAX_SERVERS} MCP servers can be configured.`);
    }
    const existing = await tx.mcpServer.findMany({ select: { slug: true, name: true } });
    if (existing.some((server) => server.name === validation.value!.name)) {
      throw new McpPermissionError("MCP_NAME_TAKEN", 409, "An MCP server with this name already exists.");
    }
    const slug = slugify(validation.value!.name, new Set(existing.map((server) => server.slug)));
    const created = await tx.mcpServer.create({
      data: {
        slug,
        name: validation.value!.name,
        transport: config.transport,
        command: config.command,
        args: config.args,
        env: config.env as Prisma.InputJsonValue,
        url: config.url,
        headers: config.headers as Prisma.InputJsonValue,
        enabled: false,
        authorizedAt: null,
        allowPrivateNetwork: config.allowPrivateNetwork,
        revision: 0,
        configHash,
        status: "UNKNOWN",
        toolsComplete: false
      },
      include: { tools: true }
    });
    await auditInTx(tx, {
      actor: "user",
      action: "mcp_server_created",
      targetType: "mcp_server",
      targetId: created.id,
      metadata: { name: created.name, transport: created.transport }
    });
    return created;
  });
}

export interface McpUpdateInput {
  name?: string;
  transport?: "STDIO" | "HTTP";
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  clearEnv?: boolean;
  url?: string | null;
  headers?: Record<string, string>;
  clearHeaders?: boolean;
  allowPrivateNetwork?: boolean;
  enabled?: boolean;
}

export async function updateMcpServer(id: string, input: McpUpdateInput) {
  const result = await db.$transaction(async (tx) => {
    await lockServerRow(tx, id);
    const existing = await tx.mcpServer.findUnique({ where: { id }, include: { tools: true } });
    if (!existing) throw new McpPermissionError("MCP_SERVER_NOT_FOUND", 404, "MCP server not found.");

    const configKeys: Array<keyof McpUpdateInput> = [
      "transport", "command", "args", "env", "clearEnv", "url", "headers", "clearHeaders", "allowPrivateNetwork"
    ];
    const configRequested = configKeys.some((key) => key in input && input[key] !== undefined);
    let current = existing;
    let configChanged = false;
    let authorizationInvalidated = false;
    let revokedCount = 0;

    if (configRequested) {
      const validation = validateMcpInput(input as Parameters<typeof validateMcpInput>[0], existing as McpServerRowLike);
      if (!validation.ok || !validation.value) {
        throw new McpPermissionError("INVALID_MCP_SERVER", 422, validation.reason ?? "Invalid MCP server configuration.");
      }
      const nextConfig = normalizedToConfig(validation.value);
      const nextHash = hashMcpConfig(nextConfig);
      if (nextHash !== existing.configHash) {
        configChanged = true;
        authorizationInvalidated = existing.authorizedAt !== null || existing.previewTokenHash !== null;
        // A config change revokes every associated tool grant (enabled tools are counted for the audit summary).
        revokedCount = existing.tools.filter((tool) => tool.enabled).length;
        await tx.mcpTool.updateMany({
          where: { serverId: id },
          data: { enabled: false, permissionVersion: { increment: 1 } }
        });
        const updated = await tx.mcpServer.update({
          where: { id },
          data: {
            name: validation.value.name,
            transport: nextConfig.transport,
            command: nextConfig.command,
            args: nextConfig.args,
            env: nextConfig.env as Prisma.InputJsonValue,
            url: nextConfig.url,
            headers: nextConfig.headers as Prisma.InputJsonValue,
            allowPrivateNetwork: nextConfig.allowPrivateNetwork,
            enabled: false,
            authorizedAt: null,
            revision: { increment: 1 },
            configHash: nextHash,
            previewTokenHash: null,
            previewRevision: null,
            previewExpiresAt: null,
            status: "UNKNOWN",
            lastError: null,
            toolsComplete: false
          },
          include: { tools: true }
        });
        await auditInTx(tx, {
          actor: "user",
          action: "mcp_server_updated",
          targetType: "mcp_server",
          targetId: id,
          metadata: { name: updated.name, transport: updated.transport, revision: updated.revision }
        });
        if (authorizationInvalidated) {
          await auditInTx(tx, {
            actor: "user",
            action: "mcp_server_authorization_invalidated",
            targetType: "mcp_server",
            targetId: id,
            metadata: { revision: updated.revision }
          });
        }
        await auditInTx(tx, {
          actor: "user",
          action: "mcp_tool_grants_revoked",
          targetType: "mcp_server",
          targetId: id,
          metadata: { toolCount: updated.tools.length, revokedCount }
        });
        return { server: updated, configChanged: true, invalidated: true };
      }
    }

    const updates: Prisma.McpServerUpdateInput = {};
    let mutated = false;
    let disabling = false;
    if (input.name !== undefined && input.name.trim() !== existing.name) {
      const name = input.name.trim();
      if (!name) throw new McpPermissionError("INVALID_MCP_SERVER", 422, "Server name cannot be empty.");
      const clash = await tx.mcpServer.findFirst({ where: { name, id: { not: id } }, select: { id: true } });
      if (clash) throw new McpPermissionError("MCP_NAME_TAKEN", 409, "An MCP server with this name already exists.");
      updates.name = name;
      updates.revision = { increment: 1 };
      mutated = true;
    }

    if (input.enabled !== undefined) {
      if (input.enabled) {
        if (!existing.authorizedAt) {
          throw new McpPermissionError("AUTHORIZATION_REQUIRED", 409, "Authorize this MCP server configuration before enabling it.");
        }
        if (!existing.enabled) {
          updates.enabled = true;
          updates.revision = { increment: 1 };
          mutated = true;
        }
      } else if (existing.enabled) {
        updates.enabled = false;
        updates.revision = { increment: 1 };
        mutated = true;
        disabling = true;
      }
    }

    if (!mutated) {
      return { server: existing, configChanged: false, invalidated: false };
    }
    const updated = await tx.mcpServer.update({ where: { id }, data: updates, include: { tools: true } });
    await auditInTx(tx, {
      actor: "user",
      action: disabling ? "mcp_server_disabled" : "mcp_server_updated",
      targetType: "mcp_server",
      targetId: id,
      metadata: { name: updated.name, enabled: updated.enabled, revision: updated.revision }
    });
    return { server: updated, configChanged: false, invalidated: true };
  });
  return result;
}

export async function previewMcpServer(id: string) {
  return db.$transaction(async (tx) => {
    await lockServerRow(tx, id);
    const server = await tx.mcpServer.findUnique({ where: { id } });
    if (!server) throw new McpPermissionError("MCP_SERVER_NOT_FOUND", 404, "MCP server not found.");
    const { token, hash, expiresAt } = generatePreviewToken();
    await tx.mcpServer.update({
      where: { id },
      data: { previewTokenHash: hash, previewRevision: server.revision, previewExpiresAt: expiresAt }
    });
    const config = configFromRow(server as McpServerRowLike);
    return {
      previewToken: token,
      expiresAt,
      revision: server.revision,
      config: redactedPreview(config)
    };
  });
}

export async function authorizeMcpServer(id: string, input: { confirm: true; previewToken: string }) {
  return db.$transaction(async (tx) => {
    await lockServerRow(tx, id);
    const server = await tx.mcpServer.findUnique({ where: { id }, include: { tools: true } });
    if (!server) throw new McpPermissionError("MCP_SERVER_NOT_FOUND", 404, "MCP server not found.");
    const expires = server.previewExpiresAt;
    const valid = input.confirm === true &&
      server.previewRevision === server.revision &&
      expires !== null &&
      expires.getTime() > Date.now() &&
      verifyPreviewToken(input.previewToken, server.previewTokenHash);
    if (!valid) {
      throw new McpPermissionError("PREVIEW_EXPIRED_OR_STALE", 409, "The preview token is expired or the configuration changed. Preview the server again.");
    }
    const updated = await tx.mcpServer.update({
      where: { id },
      data: {
        authorizedAt: new Date(),
        previewTokenHash: null,
        previewRevision: null,
        previewExpiresAt: null
      },
      include: { tools: true }
    });
    await auditInTx(tx, {
      actor: "user",
      action: "mcp_server_authorized",
      targetType: "mcp_server",
      targetId: id,
      metadata: { revision: updated.revision, transport: updated.transport }
    });
    return updated;
  });
}

export async function deleteMcpServer(id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockServerRow(tx, id);
    const server = await tx.mcpServer.findUnique({ where: { id }, select: { id: true, name: true, transport: true } });
    if (!server) throw new McpPermissionError("MCP_SERVER_NOT_FOUND", 404, "MCP server not found.");
    await tx.mcpServer.delete({ where: { id } });
    await auditInTx(tx, {
      actor: "user",
      action: "mcp_server_deleted",
      targetType: "mcp_server",
      targetId: id,
      metadata: { name: server.name, transport: server.transport }
    });
  });
}

export async function setMcpToolEnabled(toolId: string, enabled: boolean) {
  return db.$transaction(async (tx) => {
    const located = await tx.mcpTool.findUnique({ where: { id: toolId }, select: { serverId: true } });
    if (!located) throw new McpPermissionError("MCP_TOOL_NOT_FOUND", 404, "MCP tool not found.");
    await lockServerRow(tx, located.serverId);
    const tool = await tx.mcpTool.findUnique({ where: { id: toolId } });
    const server = await tx.mcpServer.findUnique({ where: { id: located.serverId } });
    if (!tool || !server) throw new McpPermissionError("MCP_TOOL_NOT_FOUND", 404, "MCP tool not found.");
    if (enabled && !tool.exposable) {
      throw new McpPermissionError("MCP_TOOL_NOT_EXPOSABLE", 422, tool.blockedReason ?? "This tool schema is not exposable.");
    }
    if (enabled && !server.authorizedAt) {
      throw new McpPermissionError("AUTHORIZATION_REQUIRED", 409, "Authorize this MCP server before enabling its tools.");
    }
    if (tool.enabled === enabled) {
      return { tool, serverId: server.id, revision: server.revision, changed: false };
    }
    const updated = await tx.mcpTool.update({
      where: { id: toolId },
      data: { enabled, permissionVersion: { increment: 1 } }
    });
    const updatedServer = await tx.mcpServer.update({ where: { id: server.id }, data: { revision: { increment: 1 } }, select: { revision: true } });
    await auditInTx(tx, {
      actor: "user",
      action: enabled ? "mcp_tool_enabled" : "mcp_tool_disabled",
      targetType: "mcp_tool",
      targetId: toolId,
      metadata: { serverId: server.id, name: tool.name, permissionVersion: updated.permissionVersion }
    });
    return { tool: updated, serverId: server.id, revision: updatedServer.revision, changed: true };
  });
}

export interface McpTestJobSnapshot {
  serverId: string;
  revision: number;
  configHash: string;
}

export type McpTestAdmission =
  | { ok: true; intentId: string; server: McpServerRowLike }
  | { ok: false; code: string; status: number; message: string };

export async function admitMcpTest(job: McpTestJobSnapshot): Promise<McpTestAdmission> {
  return db.$transaction(async (tx) => {
    await lockServerRow(tx, job.serverId);
    const server = await tx.mcpServer.findUnique({ where: { id: job.serverId } });
    if (!server) return { ok: false, code: "MCP_SERVER_NOT_FOUND", status: 404, message: "MCP server not found." };
    const allowed = server.authorizedAt !== null && server.revision === job.revision && server.configHash === job.configHash;
    if (!allowed) {
      await auditInTx(tx, {
        actor: "worker",
        action: "mcp_test_rejected_stale",
        targetType: "mcp_server",
        targetId: job.serverId,
        metadata: { revision: job.revision, currentRevision: server.revision }
      });
      return { ok: false, code: "mcp_test_rejected_stale", status: 409, message: "MCP test job is stale or not authorized." };
    }
    const intentId = randomUUID();
    await auditInTx(tx, {
      actor: "worker",
      action: "mcp_server_test_started",
      targetType: "mcp_server",
      targetId: job.serverId,
      metadata: { intentId, revision: server.revision, serverId: server.id }
    });
    return { ok: true, intentId, server: server as McpServerRowLike };
  });
}

export interface McpCallAdmissionInput {
  serverId: string;
  toolId: string;
  expectedConfigHash: string;
  expectedPermissionVersion: number;
  runId: string;
  exposedName: string;
}

export type McpCallAdmission =
  | { ok: true; intentId: string; server: McpServerRowLike; tool: NonNullable<McpServerRowLike["tools"]>[number] }
  | { ok: false; code: string; message: string };

export async function admitMcpToolCall(input: McpCallAdmissionInput): Promise<McpCallAdmission> {
  return db.$transaction(async (tx) => {
    await lockServerRow(tx, input.serverId);
    const server = await tx.mcpServer.findUnique({ where: { id: input.serverId } });
    if (!server) return { ok: false, code: "MCP_SERVER_NOT_FOUND", message: "MCP server not found." };
    const authorized = server.authorizedAt !== null &&
      server.enabled &&
      server.configHash === input.expectedConfigHash;
    if (!authorized) return { ok: false, code: "MCP_AUTHORIZATION_REQUIRED", message: "MCP server is not authorized or enabled for this call." };
    const tool = await tx.mcpTool.findUnique({ where: { id: input.toolId } });
    if (!tool || tool.serverId !== server.id) return { ok: false, code: "MCP_TOOL_NOT_FOUND", message: "MCP tool not found." };
    if (!tool.enabled || !tool.exposable || tool.permissionVersion !== input.expectedPermissionVersion) {
      return { ok: false, code: "MCP_TOOL_NOT_AUTHORIZED", message: "MCP tool is disabled, not exposable or its permission changed." };
    }
    const intentId = randomUUID();
    await auditInTx(tx, {
      actor: "worker",
      action: "mcp_tool_call_started",
      targetType: "mcp_tool",
      targetId: tool.id,
      metadata: {
        intentId,
        serverId: server.id,
        toolId: tool.id,
        toolName: tool.name,
        exposedName: input.exposedName,
        runId: input.runId,
        revision: server.revision,
        permissionVersion: tool.permissionVersion
      }
    });
    return { ok: true, intentId, server: server as McpServerRowLike, tool };
  });
}

export async function recordMcpTestOutcome(input: {
  serverId: string;
  intentId: string;
  status: "completed" | "failed" | "invalidated";
  durationMs: number;
  toolsCount?: number;
  toolsComplete?: boolean;
}): Promise<boolean> {
  try {
    await db.auditEvent.create({
      data: {
        actor: "worker",
        action: "mcp_server_tested",
        targetType: "mcp_server",
        targetId: input.serverId,
        metadata: {
          intentId: input.intentId,
          status: input.status,
          durationMs: input.durationMs,
          toolsCount: input.toolsCount ?? null,
          toolsComplete: input.toolsComplete ?? null
        } as Prisma.InputJsonValue
      }
    });
    return true;
  } catch {
    return false;
  }
}

export async function recordMcpToolOutcome(input: {
  toolId: string;
  serverId: string;
  toolName: string;
  exposedName: string;
  runId: string;
  intentId: string;
  status: "completed" | "failed" | "invalidated";
  durationMs: number;
}): Promise<boolean> {
  try {
    await db.auditEvent.create({
      data: {
        actor: "agent",
        action: "mcp_tool_called",
        targetType: "mcp_tool",
        targetId: input.toolId,
        metadata: {
          intentId: input.intentId,
          serverId: input.serverId,
          toolName: input.toolName,
          exposedName: input.exposedName,
          runId: input.runId,
          status: input.status,
          durationMs: input.durationMs
        } as Prisma.InputJsonValue
      }
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Startup reconciliation: an intent older than twice the maximum call timeout
 * with no recorded outcome is closed as unknown and never re-executed.
 */
export async function reconcileMcpAuditIntents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 65_000);
  const started = await db.auditEvent.findMany({
    where: {
      action: { in: ["mcp_tool_call_started", "mcp_server_test_started"] },
      createdAt: { lt: cutoff }
    }
  });
  if (started.length === 0) return 0;
  const outcomes = await db.auditEvent.findMany({
    where: {
      action: { in: ["mcp_tool_called", "mcp_server_tested", "mcp_tool_call_unknown", "mcp_server_test_unknown"] },
      createdAt: { gte: new Date(Math.min(...started.map((event) => event.createdAt.getTime()))) }
    },
    select: { metadata: true }
  });
  const seen = new Set<string>();
  for (const event of outcomes) {
    if (event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)) {
      const intentId = (event.metadata as Record<string, unknown>).intentId;
      if (typeof intentId === "string") seen.add(intentId);
    }
  }
  let reconciled = 0;
  for (const event of started) {
    const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
      ? event.metadata as Record<string, unknown>
      : {};
    const intentId = typeof metadata.intentId === "string" ? metadata.intentId : null;
    if (!intentId || seen.has(intentId)) continue;
    const action = event.action === "mcp_tool_call_started" ? "mcp_tool_call_unknown" : "mcp_server_test_unknown";
    await db.auditEvent.create({
      data: {
        actor: "worker",
        action,
        targetType: event.targetType,
        targetId: event.targetId,
        metadata: { intentId, status: "unknown", startedAt: event.createdAt.toISOString() } as Prisma.InputJsonValue
      }
    }).catch(() => undefined);
    seen.add(intentId);
    reconciled += 1;
  }
  return reconciled;
}

export function redactedServerForResponse(row: McpServerRowLike): Record<string, unknown> {
  const base = redactedServerForApi(row);
  return base;
}

export { maskSecretMap };
