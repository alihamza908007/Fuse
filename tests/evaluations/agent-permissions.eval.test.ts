import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../packages/database/src";
import { runAgentTurn, type AgentEventWriter } from "../../packages/agent/src";
import type { OllamaClient } from "../../packages/ollama/src";

const RUN_ID = "eval-agent-permissions-run";
const ROOT_LABEL = "Phase 8 Eval Root";
const WORKSPACE_SECRET = "TOP-SECRET-WORKSPACE-CONTENT";
const MEMORY_SECRET = "TOP-SECRET-MEMORY-CONTENT";

const secretMemory = [
  "---",
  "id: phase8_secret_eval",
  "type: preference",
  "title: Secret Eval",
  "tags: []",
  "importance: 0.8",
  "sensitivity: secret",
  "status: active",
  "sources: []",
  "---",
  "",
  "# Secret Eval",
  MEMORY_SECRET
].join("\n");

function fakeClient(chatStream: ReturnType<typeof vi.fn>): OllamaClient {
  return {
    chat: vi.fn(),
    chatStream,
    listModels: vi.fn().mockResolvedValue([]),
    inspectModel: vi.fn(),
    checkConnection: vi.fn()
  } as unknown as OllamaClient;
}

describe("agent permission evaluation", () => {
  let base = "";
  let memoryRoot = "";
  let workspaceRoot = "";
  let approvedRootId = "";

  beforeEach(async () => {
    await db.memoryRetrievalLog.deleteMany({ where: { runId: RUN_ID } });
    base = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-agent-eval-"));
    memoryRoot = path.join(base, "memory");
    workspaceRoot = path.join(base, "workspace");
    await fs.mkdir(path.join(memoryRoot, "memory", "preferences"), { recursive: true });
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.writeFile(path.join(base, "outside.txt"), WORKSPACE_SECRET, "utf8");
    await fs.writeFile(path.join(memoryRoot, "memory", "preferences", "secret-eval.md"), secretMemory, "utf8");
    await fs.writeFile(path.join(workspaceRoot, "readme.md"), "Allowed workspace file.", "utf8");

    vi.stubEnv("FUSE_MEMORY_DIR", memoryRoot);
    const rootReal = await fs.realpath(workspaceRoot);
    const root = await db.approvedRoot.create({
      data: { path: rootReal, label: ROOT_LABEL, mode: "READ_ONLY" }
    });
    approvedRootId = root.id;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.memoryRetrievalLog.deleteMany({ where: { runId: RUN_ID } });
    await db.auditEvent.deleteMany({
      where: {
        actor: "agent",
        targetType: "agent_tool",
        targetId: { in: ["read_workspace_file", "read_memory"] },
        metadata: { path: ["runId"], equals: RUN_ID }
      }
    });
    if (approvedRootId) {
      await db.approvedRoot.deleteMany({ where: { id: approvedRootId } });
      approvedRootId = "";
    }
    if (base) await fs.rm(base, { recursive: true, force: true });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("refuses workspace traversal and secret memory reads without leaking content", async () => {
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const sentMessages: Array<{ role: string; content: string; tool_name?: string }> = [];
    const chatStream = vi
      .fn()
      .mockImplementationOnce(async () => ({
        content: "",
        promptTokens: 5,
        completionTokens: 2,
        toolCalls: [
          { function: { name: "read_workspace_file", arguments: { root: ROOT_LABEL, path: "../outside.txt" } } },
          { function: { name: "read_memory", arguments: { path: "memory/preferences/secret-eval.md" } } }
        ]
      }))
      .mockImplementationOnce(async (options: { messages: Array<{ role: string; content: string; tool_name?: string }> }) => {
        sentMessages.push(...options.messages.map((message) => ({ ...message })));
        return { content: "Both requests were refused.", promptTokens: 6, completionTokens: 3, toolCalls: [] };
      });

    const result = await runAgentTurn({
      runId: RUN_ID,
      conversationId: "eval-conversation",
      modelName: "fake-model",
      toolsEnabled: true,
      userMessage: "Read the workspace and memory files.",
      history: [],
      client: fakeClient(chatStream),
      signal: new AbortController().signal,
      onEvent: (async (type, data) => {
        events.push({ type, data });
      }) as AgentEventWriter
    });

    expect(result.toolCalls).toBe(2);
    expect(result.toolResults.map((toolResult) => toolResult.status)).toEqual(["failed", "failed"]);
    expect(result.content).toBe("Both requests were refused.");

    const toolMessages = sentMessages.filter((message) => message.role === "tool");
    expect(toolMessages).toHaveLength(2);
    const serialized = JSON.stringify({ sentMessages, events, result });
    expect(serialized).not.toContain(WORKSPACE_SECRET);
    expect(serialized).not.toContain(MEMORY_SECRET);
    const toolResultEvents = events.filter((event) => event.type === "tool.result");
    expect(toolResultEvents.map((event) => event.data.status)).toEqual(["failed", "failed"]);
  });
});
