import { db, Prisma } from "@fuse/database";
import {
  admitMcpTest,
  recordMcpTestOutcome
} from "./admission";
import {
  discoverToolsOnce,
  invalidateMcpServer,
  MCP_MAX_TOOLS_PER_SERVER,
  sanitizeServerError,
  type McpDiscoveryTool
} from "./client";
import type { McpServerRowLike } from "./config";
import { validateInputSchema } from "./schema";
import { buildExposedName, hashToolDefinition } from "./tools";

export interface McpTestJobData {
  kind: "mcp_test";
  serverId: string;
  revision: number;
  configHash: string;
}

function lockServer(tx: Prisma.TransactionClient, serverId: string): Promise<unknown> {
  return tx.$queryRaw`SELECT "id" FROM "McpServer" WHERE "id" = ${serverId} FOR UPDATE`;
}

interface PreparedTool {
  name: string;
  exposedName: string;
  description: string;
  inputSchema: Prisma.InputJsonValue;
  exposable: boolean;
  blockedReason: string | null;
  definitionHash: string;
}

function prepareTools(server: McpServerRowLike & { slug: string }, rawTools: McpDiscoveryTool[]): PreparedTool[] {
  const prepared: PreparedTool[] = [];
  const seenNames = new Set<string>();
  const seenExposed = new Set<string>();
  for (const raw of rawTools) {
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!name || name.length > 200 || seenNames.has(name)) continue;
    seenNames.add(name);
    const description = typeof raw.description === "string" ? raw.description.slice(0, 10_000) : "";
    const rawSchema = raw.inputSchema === undefined ? { type: "object", properties: {} } : raw.inputSchema;
    const schemaCheck = validateInputSchema(rawSchema);
    let exposable = schemaCheck.valid;
    let blockedReason: string | null = schemaCheck.valid ? null : schemaCheck.reason;
    if (prepared.length >= MCP_MAX_TOOLS_PER_SERVER) {
      exposable = false;
      blockedReason = `Exceeds the ${MCP_MAX_TOOLS_PER_SERVER}-tool per-server exposure cap.`;
    }
    let inputSchema: Prisma.InputJsonValue;
    try {
      inputSchema = (schemaCheck.valid ? schemaCheck.schema : rawSchema) as Prisma.InputJsonValue;
    } catch {
      inputSchema = {};
    }
    prepared.push({
      name,
      exposedName: buildExposedName(server.slug, name, seenExposed),
      description,
      inputSchema,
      exposable,
      blockedReason,
      definitionHash: hashToolDefinition({ name, description, inputSchema })
    });
    seenExposed.add(prepared[prepared.length - 1]!.exposedName);
  }
  return prepared;
}

async function persistDiscovery(
  server: McpServerRowLike & { slug: string },
  discovery: { tools: McpDiscoveryTool[]; toolsComplete: boolean; reason?: string }
): Promise<{ applied: boolean; storedTools: number }> {
  const prepared = prepareTools(server, discovery.tools);
  return db.$transaction(async (tx) => {
    await lockServer(tx, server.id);
    const current = await tx.mcpServer.findUnique({ where: { id: server.id }, include: { tools: true } });
    if (!current || !current.authorizedAt || current.revision !== server.revision || current.configHash !== server.configHash) {
      return { applied: false, storedTools: 0 };
    }
    const existingByName = new Map(current.tools.map((tool) => [tool.name, tool]));
    let grantsChanged = false;
    for (const entry of prepared) {
      const existing = existingByName.get(entry.name);
      if (!existing) {
        await tx.mcpTool.create({
          data: {
            serverId: server.id,
            name: entry.name,
            exposedName: entry.exposedName,
            description: entry.description,
            inputSchema: entry.inputSchema,
            enabled: false,
            exposable: entry.exposable,
            blockedReason: entry.blockedReason,
            definitionHash: entry.definitionHash,
            permissionVersion: 0
          }
        });
        continue;
      }
      if (existing.definitionHash !== entry.definitionHash) {
        const updated = await tx.mcpTool.update({
          where: { id: existing.id },
          data: {
            exposedName: entry.exposedName,
            description: entry.description,
            inputSchema: entry.inputSchema,
            enabled: false,
            exposable: entry.exposable,
            blockedReason: entry.blockedReason,
            definitionHash: entry.definitionHash,
            permissionVersion: { increment: 1 },
            discoveredAt: new Date()
          }
        });
        await tx.auditEvent.create({
          data: {
            actor: "worker",
            action: "mcp_tool_definition_changed",
            targetType: "mcp_tool",
            targetId: existing.id,
            metadata: {
              serverId: server.id,
              name: entry.name,
              permissionVersion: updated.permissionVersion
            } as Prisma.InputJsonValue
          }
        });
        grantsChanged = true;
        continue;
      }
      if (existing.enabled && !entry.exposable) {
        const updated = await tx.mcpTool.update({
          where: { id: existing.id },
          data: {
            exposedName: entry.exposedName,
            description: entry.description,
            inputSchema: entry.inputSchema,
            enabled: false,
            exposable: entry.exposable,
            blockedReason: entry.blockedReason,
            permissionVersion: { increment: 1 },
            discoveredAt: new Date()
          }
        });
        await tx.auditEvent.create({
          data: {
            actor: "worker",
            action: "mcp_tool_grants_revoked",
            targetType: "mcp_tool",
            targetId: existing.id,
            metadata: { serverId: server.id, name: entry.name, reason: entry.blockedReason, permissionVersion: updated.permissionVersion } as Prisma.InputJsonValue
          }
        });
        grantsChanged = true;
        continue;
      }
      await tx.mcpTool.update({
        where: { id: existing.id },
        data: {
          exposedName: entry.exposedName,
          description: entry.description,
          inputSchema: entry.inputSchema,
          exposable: entry.exposable,
          blockedReason: entry.blockedReason,
          definitionHash: entry.definitionHash,
          discoveredAt: new Date()
        }
      });
    }
    if (discovery.toolsComplete) {
      const listed = new Set(prepared.map((entry) => entry.name));
      const removed = current.tools.filter((tool) => !listed.has(tool.name));
      if (removed.length > 0) {
        await tx.mcpTool.deleteMany({ where: { id: { in: removed.map((tool) => tool.id) } } });
        grantsChanged = true;
      }
    }
    await tx.mcpServer.update({
      where: { id: server.id },
      data: {
        status: "TEST_SUCCEEDED",
        toolsComplete: discovery.toolsComplete,
        lastError: discovery.toolsComplete ? null : (discovery.reason ?? `Discovery incomplete: ${prepared.length} tools listed.`),
        lastCheckedAt: new Date(),
        revision: { increment: 1 }
      }
    });
    return { applied: true, storedTools: prepared.length, grantsChanged };
  });
}

async function markTestError(
  server: McpServerRowLike,
  message: string
): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockServer(tx, server.id);
    const current = await tx.mcpServer.findUnique({
      where: { id: server.id },
      select: { authorizedAt: true, revision: true, configHash: true }
    });
    if (!current || !current.authorizedAt || current.revision !== server.revision || current.configHash !== server.configHash) return;
    await tx.mcpServer.update({
      where: { id: server.id },
      data: {
        status: "ERROR",
        lastError: message.slice(0, 1000),
        lastCheckedAt: new Date(),
        toolsComplete: false,
        revision: { increment: 1 }
      }
    });
  });
}

export async function runMcpTestJob(data: McpTestJobData): Promise<{ ok: boolean; code?: string }> {
  const admission = await admitMcpTest(data);
  if (!admission.ok) return { ok: false, code: admission.code };
  const server = admission.server as McpServerRowLike & { slug: string };
  const startedAt = Date.now();
  const controller = new AbortController();
  let watchdogInvalidated = false;
  let watchdogReason = "";
  const checkStillValid = async () => {
    try {
      const row = await db.mcpServer.findUnique({
        where: { id: server.id },
        select: { authorizedAt: true, revision: true, configHash: true }
      });
      if (!row || !row.authorizedAt) {
        watchdogInvalidated = true;
        watchdogReason = "authorization revoked";
      } else if (row.revision !== server.revision || row.configHash !== server.configHash) {
        watchdogInvalidated = true;
        watchdogReason = "configuration changed";
      }
    } catch {
      watchdogInvalidated = true;
      watchdogReason = "permission check unavailable";
    }
    if (watchdogInvalidated) controller.abort(new Error(`mcp_test_invalidated: ${watchdogReason}`));
  };
  const watchdog = setInterval(() => { void checkStillValid(); }, 1_000);
  watchdog.unref?.();

  try {
    const { result } = await discoverToolsOnce(server, controller.signal);
    clearInterval(watchdog);
    if (watchdogInvalidated || controller.signal.aborted) {
      await recordMcpTestOutcome({
        serverId: server.id,
        intentId: admission.intentId,
        status: "invalidated",
        durationMs: Date.now() - startedAt,
        toolsCount: result.tools.length,
        toolsComplete: result.toolsComplete
      });
      return { ok: false, code: "mcp_test_rejected_stale" };
    }
    const persisted = await persistDiscovery(server, result);
    if (!persisted.applied) {
      await recordMcpTestOutcome({
        serverId: server.id,
        intentId: admission.intentId,
        status: "invalidated",
        durationMs: Date.now() - startedAt,
        toolsCount: result.tools.length,
        toolsComplete: result.toolsComplete
      });
      return { ok: false, code: "mcp_test_rejected_stale" };
    }
    const recorded = await recordMcpTestOutcome({
      serverId: server.id,
      intentId: admission.intentId,
      status: "completed",
      durationMs: Date.now() - startedAt,
      toolsCount: persisted.storedTools,
      toolsComplete: result.toolsComplete
    });
    if (!recorded) {
      console.error("MCP test outcome audit write failed", { serverId: server.id, intentId: admission.intentId });
    }
    return { ok: true };
  } catch (error) {
    clearInterval(watchdog);
    if (watchdogInvalidated || controller.signal.aborted) {
      await recordMcpTestOutcome({
        serverId: server.id,
        intentId: admission.intentId,
        status: "invalidated",
        durationMs: Date.now() - startedAt
      });
      return { ok: false, code: "mcp_test_rejected_stale" };
    }
    const message = sanitizeServerError(error, server);
    await markTestError(server, message).catch(() => undefined);
    const recorded = await recordMcpTestOutcome({
      serverId: server.id,
      intentId: admission.intentId,
      status: "failed",
      durationMs: Date.now() - startedAt
    });
    if (!recorded) {
      console.error("MCP test outcome audit write failed", { serverId: server.id, intentId: admission.intentId });
    }
    return { ok: false, code: "MCP_TEST_FAILED" };
  } finally {
    clearInterval(watchdog);
  }
}

export async function runMcpInvalidateJob(data: { kind: "mcp_invalidate"; serverId: string; revision: number }): Promise<void> {
  await invalidateMcpServer(data.serverId, data.revision);
}
