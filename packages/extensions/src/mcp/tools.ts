import * as z from "zod";
import { db } from "@fuse/database";
import type { AgentTool, AgentToolContext, AgentEventWriter } from "@fuse/agent";
import {
  admitMcpToolCall,
  recordMcpToolOutcome
} from "./admission";
import {
  acquireCallSlot,
  closeCachedConnection,
  getOrCreateConnection,
  MCP_CALL_TIMEOUT_MS,
  MCP_MAX_TOOLS_PER_RUN,
  MCP_MAX_TOOLS_PER_SERVER,
  type McpConnection
} from "./client";
import {
  canonicalStringify,
  sha256Hex,
  type McpServerRowLike,
  type McpToolRowLike
} from "./config";
import { validateArguments, validateInputSchema } from "./schema";

export const MCP_MAX_TOOL_OUTPUT_CHARS = 12_000;

export function sanitizeToolName(rawName: string): string {
  const cleaned = rawName
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "tool";
}

export function buildExposedName(serverSlug: string, rawToolName: string, taken?: Set<string>): string {
  const slug = sanitizeToolName(serverSlug);
  const sanitized = sanitizeToolName(rawToolName);
  const simple = `mcp__${slug}__${sanitized}`;
  if (simple.length <= 64 && !taken?.has(simple)) return simple;
  // Exposed names are capped at 64 characters. Budget: "mcp__" (5) + "__" (2)
  // + "_" (1) + 8-char suffix leaves 48 characters for slug + tool name.
  const suffixFor = (value: string) => sha256Hex(value).slice(0, 8);
  const build = (suffix: string): string => {
    const room = Math.max(2, 64 - 5 - 2 - 1 - suffix.length);
    const slugRoom = Math.max(1, Math.min(slug.length, 20, room - 1));
    const baseRoom = Math.max(1, room - slugRoom);
    return `mcp__${slug.slice(0, slugRoom)}__${sanitized.slice(0, baseRoom)}_${suffix}`;
  };
  let candidate = build(suffixFor(`${serverSlug}:${rawToolName}`));
  let counter = 1;
  while (taken?.has(candidate)) {
    candidate = build(suffixFor(`${serverSlug}:${rawToolName}:${counter}`));
    counter += 1;
  }
  return candidate;
}

export function hashToolDefinition(input: { name: string; description: string; inputSchema: unknown }): string {
  return sha256Hex(canonicalStringify({
    name: input.name,
    description: input.description ?? "",
    inputSchema: input.inputSchema ?? {}
  }));
}

interface McpContentBlock {
  type?: string;
  text?: string;
  [key: string]: unknown;
}

export function summarizeMcpToolResult(result: { content?: unknown; structuredContent?: unknown; isError?: boolean }): string {
  const blocks = Array.isArray(result.content) ? result.content as McpContentBlock[] : [];
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
    else if (block.type === "audio") parts.push("[audio]");
    else if (block.type === "resource") parts.push("[resource]");
    else parts.push(`[${String(block.type ?? "unknown")}]`);
  }
  if (parts.length === 0 && result.structuredContent !== undefined) {
    try { parts.push(JSON.stringify(result.structuredContent)); } catch { /* ignore */ }
  }
  const text = parts.join("\n").trim();
  const message = text.length > MCP_MAX_TOOL_OUTPUT_CHARS
    ? `${text.slice(0, MCP_MAX_TOOL_OUTPUT_CHARS)}\n[MCP tool result truncated.]`
    : text;
  if (result.isError) throw new Error(message || "MCP tool returned an error.");
  return message;
}

export interface McpRunToolOptions {
  onEvent: AgentEventWriter;
}

interface WatchdogState {
  invalidated: boolean;
  reason?: string;
}

async function isStillAuthorized(
  server: Pick<McpServerRowLike, "id" | "revision" | "configHash">,
  tool: Pick<McpToolRowLike, "id" | "permissionVersion">
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const serverRow = await db.mcpServer.findUnique({
      where: { id: server.id },
      select: { authorizedAt: true, enabled: true, revision: true, configHash: true }
    });
    if (!serverRow) return { ok: false, reason: "server deleted" };
    if (!serverRow.authorizedAt || !serverRow.enabled) return { ok: false, reason: "server authorization revoked" };
    if (serverRow.revision !== server.revision || serverRow.configHash !== server.configHash) {
      return { ok: false, reason: "server configuration changed" };
    }
    const toolRow = await db.mcpTool.findUnique({
      where: { id: tool.id },
      select: { enabled: true, exposable: true, permissionVersion: true, serverId: true }
    });
    if (!toolRow || toolRow.serverId !== server.id) return { ok: false, reason: "tool deleted" };
    if (!toolRow.enabled || !toolRow.exposable) return { ok: false, reason: "tool disabled" };
    if (toolRow.permissionVersion !== tool.permissionVersion) return { ok: false, reason: "tool permission changed" };
    return { ok: true };
  } catch {
    // Fail closed: if permission cannot be proven, abort.
    return { ok: false, reason: "permission check unavailable" };
  }
}

export function adaptMcpTool(server: McpServerRowLike & { slug: string }, tool: McpToolRowLike, schema: Record<string, unknown>): AgentTool {
  const exposedName = tool.exposedName;
  const description = `[MCP: ${tool.name}] ${tool.description || "MCP tool."}`.trim();
  return {
    definition: {
      type: "function",
      function: {
        name: exposedName,
        description,
        parameters: schema
      }
    },
    schema: z.record(z.string(), z.unknown()),
    timeoutMs: MCP_CALL_TIMEOUT_MS,
    mcp: true,
    handler: async (input: unknown, context: AgentToolContext) => {
      const args = (input ?? {}) as Record<string, unknown>;
      const argumentValidation = validateArguments(schema, args);
      if (!argumentValidation.ok) {
        // Rejected before admission, audit intent or tools/call.
        throw new Error(`Invalid MCP tool arguments: ${argumentValidation.errors.join("; ")}`);
      }

      let releaseSlot: (() => void) | null = null;
      releaseSlot = acquireCallSlot(server);
      const startedAt = Date.now();
      let intentId: string | null = null;
      let watchdog: ReturnType<typeof setInterval> | undefined;
      const controller = new AbortController();
      const watchdogState: WatchdogState = { invalidated: false };

      const abortWith = (reason: string) => {
        if (watchdogState.invalidated) return;
        watchdogState.invalidated = true;
        watchdogState.reason = reason;
        controller.abort(new Error(`mcp_call_invalidated: ${reason}`));
      };
      const onParentAbort = () => abortWith("run aborted");
      if (context.signal) {
        if (context.signal.aborted) abortWith("run aborted");
        else context.signal.addEventListener("abort", onParentAbort, { once: true });
      }
      const timeoutTimer = setTimeout(() => abortWith("tool call timed out"), MCP_CALL_TIMEOUT_MS);
      timeoutTimer.unref?.();

      let connection: McpConnection | null = null;
      let status: "completed" | "failed" | "invalidated" = "failed";
      try {
        const admission = await admitMcpToolCall({
          serverId: server.id,
          toolId: tool.id,
          expectedConfigHash: server.configHash,
          expectedPermissionVersion: tool.permissionVersion,
          runId: context.runId,
          exposedName
        });
        if (!admission.ok) throw new Error(`${admission.code}: ${admission.message}`);
        intentId = admission.intentId;

        watchdog = setInterval(() => {
          void isStillAuthorized(server, tool).then((check) => {
            if (!check.ok) abortWith(check.reason ?? "permission changed");
          });
        }, 1_000);
        watchdog.unref?.();

        connection = await getOrCreateConnection(server);
        if (controller.signal.aborted) throw new Error(`mcp_call_invalidated: ${watchdogState.reason ?? "aborted"}`);
        const rawResult = await connection.client.callTool(
          { name: tool.name, arguments: args },
          undefined,
          { signal: controller.signal }
        );
        if (watchdogState.invalidated) throw new Error(`mcp_call_invalidated: ${watchdogState.reason ?? "permission changed"}`);
        const text = summarizeMcpToolResult(rawResult as { content?: unknown; structuredContent?: unknown; isError?: boolean });
        status = "completed";
        const recorded = await recordMcpToolOutcome({
          toolId: tool.id,
          serverId: server.id,
          toolName: tool.name,
          exposedName,
          runId: context.runId,
          intentId,
          status,
          durationMs: Date.now() - startedAt
        });
        if (!recorded) {
          console.error("MCP tool outcome audit write failed", { toolId: tool.id, intentId });
          await context.onEvent("mcp.audit.outcome_failed", { toolId: tool.id, intentId }).catch(() => undefined);
        }
        return { value: text, summary: `MCP tool ${tool.name} completed.` };
      } catch (error) {
        if (watchdogState.invalidated && watchdogState.reason !== "tool call timed out" && watchdogState.reason !== "run aborted") {
          status = "invalidated";
          await context.onEvent("mcp_call_invalidated", {
            serverId: server.id,
            toolId: tool.id,
            exposedName,
            reason: watchdogState.reason ?? "permission changed"
          }).catch(() => undefined);
        }
        if (connection) {
          await closeCachedConnection(`${server.id}:${server.configHash}`).catch(() => undefined);
        }
        if (intentId) {
          const recorded = await recordMcpToolOutcome({
            toolId: tool.id,
            serverId: server.id,
            toolName: tool.name,
            exposedName,
            runId: context.runId,
            intentId,
            status,
            durationMs: Date.now() - startedAt
          });
          if (!recorded) {
            console.error("MCP tool outcome audit write failed", { toolId: tool.id, intentId });
            await context.onEvent("mcp.audit.outcome_failed", { toolId: tool.id, intentId }).catch(() => undefined);
          }
        }
        const message = error instanceof Error ? error.message : "MCP tool call failed.";
        throw new Error(message);
      } finally {
        if (watchdog) clearInterval(watchdog);
        clearTimeout(timeoutTimer);
        context.signal?.removeEventListener("abort", onParentAbort);
        releaseSlot?.();
      }
    }
  };
}

/**
 * Build the per-run MCP tool list from enabled servers and enabled/exposable
 * tools. Failed connections emit mcp.unavailable and never fail the run.
 */
export async function loadMcpToolsForRun(options: McpRunToolOptions): Promise<AgentTool[]> {
  const servers = await db.mcpServer.findMany({
    where: { enabled: true, authorizedAt: { not: null } },
    orderBy: { slug: "asc" },
    include: {
      tools: {
        where: { enabled: true, exposable: true },
        orderBy: { name: "asc" }
      }
    }
  });
  if (servers.length === 0) return [];
  const tools: AgentTool[] = [];
  let truncated = 0;
  for (const server of servers) {
    const serverTools = server.tools.slice(0, MCP_MAX_TOOLS_PER_SERVER);
    if (serverTools.length === 0) continue;
    try {
      await getOrCreateConnection(server as McpServerRowLike);
    } catch (error) {
      await options.onEvent("mcp.unavailable", {
        serverId: server.id,
        server: server.slug,
        message: error instanceof Error ? error.message : "MCP server unavailable."
      }).catch(() => undefined);
      continue;
    }
    for (const tool of serverTools) {
      if (tools.length >= MCP_MAX_TOOLS_PER_RUN) {
        truncated += 1;
        continue;
      }
      const schemaValidation = validateInputSchema(tool.inputSchema);
      if (!schemaValidation.valid) continue;
      tools.push(adaptMcpTool(server as McpServerRowLike & { slug: string }, tool as McpToolRowLike, schemaValidation.schema));
    }
  }
  if (truncated > 0) {
    await options.onEvent("mcp.tools.truncated", {
      dropped: truncated,
      cap: MCP_MAX_TOOLS_PER_RUN
    }).catch(() => undefined);
  }
  return tools;
}

export function exposedNameForTool(serverSlug: string, rawName: string, taken?: Set<string>): string {
  return buildExposedName(serverSlug, rawName, taken);
}
