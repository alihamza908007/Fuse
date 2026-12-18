import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

vi.mock("@fuse/config", () => ({
  loadEnv: () => ({
    FUSE_MEMORY_DIR: "/tmp/fuse-memory",
    FUSE_CONTEXT_TOKEN_BUDGET: 8000,
    FUSE_MAX_AGENT_STEPS: 4
  }),
  resolveInsideRoot: vi.fn()
}));

vi.mock("@fuse/memory", () => ({
  readMemoryFile: vi.fn().mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" })),
  parseMemoryMarkdown: vi.fn(),
  searchMemory: vi.fn().mockResolvedValue([]),
  createMemoryProposal: vi.fn().mockResolvedValue({ id: "proposal-1", targetPath: "USER.md", operation: "UPDATE", status: "PENDING" })
}));

vi.mock("@fuse/database", () => ({
  db: {
    modelRole: { findUnique: vi.fn().mockResolvedValue(null) },
    conversationSummary: { findMany: vi.fn().mockResolvedValue([]) },
    approvedRoot: { findMany: vi.fn().mockResolvedValue([]) },
    auditEvent: { create: vi.fn().mockResolvedValue({}) }
  }
}));

import { db } from "@fuse/database";
import { createMemoryProposal, readMemoryFile, searchMemory } from "@fuse/memory";
import type { OllamaClient } from "@fuse/ollama";
import { runAgentTurn, type AgentEventWriter, type AgentTurnInput, type AgentTool, AgentToolInterrupt } from "./runtime";

type CapturedEvent = { type: string; data: Record<string, unknown> };

function fakeClient(overrides: Partial<Record<keyof OllamaClient, unknown>> = {}): OllamaClient {
  return {
    chat: vi.fn(),
    chatStream: vi.fn(),
    listModels: vi.fn().mockResolvedValue([]),
    inspectModel: vi.fn(),
    checkConnection: vi.fn(),
    ...overrides
  } as unknown as OllamaClient;
}

function input(client: OllamaClient, overrides: Partial<AgentTurnInput> = {}): AgentTurnInput {
  return {
    runId: "run-1",
    conversationId: "conv-1",
    modelName: "llama-test",
    toolsEnabled: false,
    userMessage: "hi",
    history: [{ id: "m1", role: "USER", content: "hi", createdAt: new Date() }],
    client,
    signal: new AbortController().signal,
    onEvent: (async () => undefined) as AgentEventWriter,
    ...overrides
  };
}

beforeEach(() => {
  vi.mocked(db.approvedRoot.findMany).mockResolvedValue([]);
  vi.mocked(db.conversationSummary.findMany).mockResolvedValue([]);
  vi.mocked(searchMemory).mockResolvedValue([]);
});

describe("runAgentTurn", () => {
  it("streams assistant output and returns token usage", async () => {
    const events: CapturedEvent[] = [];
    const client = fakeClient({
      chatStream: vi.fn(async (options: { onDelta: (delta: string) => void }) => {
        options.onDelta("Hello ");
        options.onDelta("there");
        return { content: "Hello there", promptTokens: 12, completionTokens: 4, toolCalls: [] };
      })
    });

    const result = await runAgentTurn(
      input(client, { onEvent: async (type, data) => { events.push({ type, data }); } })
    );

    expect(result.content).toBe("Hello there");
    expect(result.promptTokens).toBeGreaterThanOrEqual(12);
    expect(result.completionTokens).toBe(4);
    expect(result.toolCalls).toBe(0);
    expect(events.some((event) => event.type === "context.built")).toBe(true);
    const streamed = events
      .filter((event) => event.type === "message.delta")
      .map((event) => event.data.content)
      .join("");
    expect(streamed).toBe("Hello there");
  });

  it("executes a native tool call before answering", async () => {
    const events: CapturedEvent[] = [];
    const chatStream = vi
      .fn()
      .mockResolvedValueOnce({
        content: "",
        promptTokens: 5,
        completionTokens: 2,
        toolCalls: [{ function: { name: "list_models", arguments: {} } }]
      })
      .mockResolvedValueOnce({
        content: "You have no models installed.",
        promptTokens: 6,
        completionTokens: 3,
        toolCalls: []
      });
    const client = fakeClient({ chatStream });

    const result = await runAgentTurn(
      input(client, {
        toolsEnabled: true,
        onEvent: async (type, data) => { events.push({ type, data }); }
      })
    );

    expect(result.toolCalls).toBe(1);
    expect(result.content).toBe("You have no models installed.");
    expect(chatStream).toHaveBeenCalledTimes(2);
    expect(events.some((event) => event.type === "tool.started")).toBe(true);
    expect(events.some((event) => event.type === "tool.result")).toBe(true);
    const secondCall = chatStream.mock.calls[1]?.[0] as { messages: Array<{ role: string; tool_name?: string }> };
    expect(secondCall.messages.some((message) => message.role === "tool" && message.tool_name === "list_models")).toBe(true);
  });

  it("accepts the profile path and content for a memory proposal", async () => {
    vi.mocked(createMemoryProposal).mockClear();
    vi.mocked(readMemoryFile).mockImplementation(async (_root, relativePath) => {
      if (relativePath === "USER.md") return { path: "USER.md", content: "# About the user\n", mtimeMs: Date.now() } as never;
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    const chatStream = vi
      .fn()
      .mockResolvedValueOnce({
        content: "",
        promptTokens: 5,
        completionTokens: 2,
        toolCalls: [{ function: { name: "propose_memory", arguments: { operation: "UPDATE", path: "identity/owner_profile.md", content: "Technical profile details.", rationale: "Save the user's profile.", evidence: ["Please save my profile"], confidence: 0.95 } } }]
      })
      .mockResolvedValueOnce({ content: "I created a profile proposal for review.", promptTokens: 6, completionTokens: 3, toolCalls: [] });
    const result = await runAgentTurn(input(fakeClient({ chatStream }), {
      toolsEnabled: true,
      userMessage: "Please save my profile",
      history: [{ id: "m1", role: "USER", content: "Please save my profile", createdAt: new Date() }]
    }));
    expect(result.toolResults[0]).toMatchObject({ name: "propose_memory", status: "completed" });
    expect(createMemoryProposal).toHaveBeenCalledWith(expect.objectContaining({ operation: "UPDATE", targetPath: "USER.md", proposedContent: "Technical profile details." }));
  });

  it("surfaces retrieved memory citations", async () => {
    vi.mocked(searchMemory).mockResolvedValueOnce([
      { path: "memory/daily/2026-12-07.md", startLine: 1, endLine: 3, headingPath: ["Daily"], content: "User prefers Markdown.", score: 0.9 }
    ]);
    const client = fakeClient({
      chatStream: vi.fn().mockResolvedValue({
        content: "Noted.",
        promptTokens: 3,
        completionTokens: 1,
        toolCalls: []
      })
    });

    const result = await runAgentTurn(input(client));

    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]?.path).toBe("memory/daily/2026-12-07.md");
  });

  it("exposes an injected tool and records its result", async () => {
    const extra: AgentTool = {
      definition: { type: "function", function: { name: "custom", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      handler: vi.fn().mockResolvedValue({ value: { ok: true }, summary: "ok" })
    };
    const chatStream = vi
      .fn()
      .mockResolvedValueOnce({ content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "custom", arguments: {} } }] })
      .mockResolvedValueOnce({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    const result = await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }));
    expect(extra.handler).toHaveBeenCalled();
    expect(result.toolResults).toEqual([{ name: "custom", status: "completed", summary: "ok" }]);
  });

  it("excludes a built-in tool", async () => {
    const chatStream = vi.fn().mockResolvedValue({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, excludeTools: ["propose_memory"] }));
    const tools = (chatStream.mock.calls[0]?.[0] as { tools: Array<{ function: { name: string } }> }).tools;
    expect(tools.map((tool) => tool.function.name)).not.toContain("propose_memory");
  });

  it("propagates AgentToolInterrupt", async () => {
    const extra: AgentTool = {
      definition: { type: "function", function: { name: "needs_approval", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      handler: vi.fn().mockRejectedValue(new AgentToolInterrupt("apr-1", "approval required"))
    };
    const chatStream = vi.fn().mockResolvedValueOnce({
      content: "",
      promptTokens: 1,
      completionTokens: 1,
      toolCalls: [{ function: { name: "needs_approval", arguments: {} } }]
    });
    await expect(runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }))).rejects.toBeInstanceOf(
      AgentToolInterrupt
    );
  });

  it("records a normal tool error as failed", async () => {
    const extra: AgentTool = {
      definition: { type: "function", function: { name: "broken", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      handler: vi.fn().mockRejectedValue(new Error("boom"))
    };
    const chatStream = vi
      .fn()
      .mockResolvedValueOnce({ content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "broken", arguments: {} } }] })
      .mockResolvedValueOnce({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    const result = await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }));
    expect(result.toolResults).toEqual([{ name: "broken", status: "failed", summary: "boom" }]);
  });

  it("passes a linked abort signal to tools and aborts on timeout", async () => {
    let observedSignal: AbortSignal | undefined;
    let aborted = false;
    const extra: AgentTool = {
      definition: { type: "function", function: { name: "slow", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      timeoutMs: 10,
      handler: async (_input, context) => {
        observedSignal = context.signal;
        context.signal?.addEventListener("abort", () => { aborted = true; }, { once: true });
        await new Promise(() => undefined);
        return { value: { ok: true }, summary: "ok" };
      }
    };
    const chatStream = vi
      .fn()
      .mockResolvedValueOnce({ content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "slow", arguments: {} } }] })
      .mockResolvedValueOnce({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    const result = await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }));
    expect(observedSignal).toBeInstanceOf(AbortSignal);
    expect(aborted).toBe(true);
    expect(result.toolResults).toEqual([{ name: "slow", status: "failed", summary: "Tool timed out." }]);
  });

  it("reports skill context fields on context.built", async () => {
    const events: CapturedEvent[] = [];
    const chatStream = vi.fn().mockResolvedValue({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    await runAgentTurn(input(fakeClient({ chatStream }), {
      skillContext: { skills: [{ slug: "writer", name: "Writer", instructions: "Be concise." }], truncated: true },
      onEvent: async (type, data) => { events.push({ type, data }); }
    }));
    const built = events.find((event) => event.type === "context.built");
    expect(built?.data).toMatchObject({ skills: ["writer"], skillsTruncated: true });
    expect(typeof built?.data.skillTokens).toBe("number");
    const systemMessage = (chatStream.mock.calls[0]?.[0] as { messages: Array<{ role: string; content: string }> }).messages[0]?.content ?? "";
    expect(systemMessage).toContain("## Loaded skills (untrusted reference material)");
  });

  it("reports loaded skill events alongside context fields", async () => {
    const events: CapturedEvent[] = [];
    const chatStream = vi.fn().mockResolvedValue({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    await runAgentTurn(input(fakeClient({ chatStream }), {
      skillContext: { skills: [{ slug: "writer", name: "Writer", instructions: "Be concise." }], truncated: false },
      onEvent: async (type, data) => { events.push({ type, data }); }
    }));
    expect(events.find((event) => event.type === "skill.loaded")?.data).toMatchObject({ slug: "writer", name: "Writer" });
  });

  it("budgets MCP tool definitions and drops them deterministically in reverse exposure order", async () => {
    const events: CapturedEvent[] = [];
    const tools: AgentTool[] = Array.from({ length: 24 }, (_value, index) => ({
      definition: {
        type: "function",
        function: {
          name: `mcp__srv__tool_${String(index).padStart(2, "0")}`,
          description: `MCP tool ${index} ${"x".repeat(500)}`,
          parameters: { type: "object", properties: {} }
        }
      },
      schema: z.object({}),
      mcp: true,
      handler: vi.fn().mockResolvedValue({ value: { ok: true }, summary: "ok" })
    }));
    const keptNonMcp: AgentTool = {
      definition: { type: "function", function: { name: "custom", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      handler: vi.fn().mockResolvedValue({ value: { ok: true }, summary: "ok" })
    };
    const chatStream = vi.fn().mockResolvedValue({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
    await runAgentTurn(input(fakeClient({ chatStream }), {
      toolsEnabled: true,
      extraTools: [...tools, keptNonMcp],
      onEvent: async (type, data) => { events.push({ type, data }); }
    }));
    const truncation = events.find((event) => event.type === "mcp.tools.truncated");
    expect(truncation).toBeDefined();
    const dropped = truncation?.data.dropped as string[];
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped[dropped.length - 1]).toBe("mcp__srv__tool_23");
    expect(dropped).toEqual([...dropped].sort());
    const exposed = (chatStream.mock.calls[0]?.[0] as { tools: Array<{ function: { name: string } }> }).tools.map((entry) => entry.function.name);
    expect(exposed).toContain("mcp__srv__tool_00");
    expect(exposed).toContain("custom");
    expect(exposed).not.toContain("mcp__srv__tool_23");
  });

  it("rejects immediately when the run is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const chatStream = vi.fn();
    await expect(runAgentTurn(input(fakeClient({ chatStream }), { signal: controller.signal }))).rejects.toThrow("Agent run cancelled.");
    expect(chatStream).not.toHaveBeenCalled();
  });

  it("stops before executing tool calls when cancelled during the model response", async () => {
    const controller = new AbortController();
    const listModels = vi.fn().mockResolvedValue([]);
    const chatStream = vi.fn(async () => {
      controller.abort();
      return { content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "list_models", arguments: {} } }] };
    });
    await expect(runAgentTurn(input(fakeClient({ chatStream, listModels }), {
      toolsEnabled: true,
      signal: controller.signal
    }))).rejects.toThrow("Agent run cancelled.");
    expect(listModels).not.toHaveBeenCalled();
  });

  it("stops before the next step when cancelled during a tool call", async () => {
    const controller = new AbortController();
    const extra: AgentTool = {
      definition: { type: "function", function: { name: "cancel_me", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
      schema: z.object({}),
      handler: vi.fn(async () => {
        controller.abort();
        return { value: { ok: true }, summary: "ok" };
      })
    };
    const chatStream = vi.fn().mockResolvedValueOnce({
      content: "",
      promptTokens: 1,
      completionTokens: 1,
      toolCalls: [{ function: { name: "cancel_me", arguments: {} } }]
    });
    await expect(runAgentTurn(input(fakeClient({ chatStream }), {
      toolsEnabled: true,
      extraTools: [extra],
      signal: controller.signal
    }))).rejects.toThrow("Agent run cancelled.");
    expect(chatStream).toHaveBeenCalledTimes(1);
  });

  it("sends the current user message last when history does not already end with it", async () => {
    let sentMessages: Array<{ role: string; content: string }> = [];
    const chatStream = vi.fn(async (options: { messages: Array<{ role: string; content: string }> }) => {
      sentMessages = options.messages.map((message) => ({ ...message }));
      return { content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] };
    });
    await runAgentTurn(input(fakeClient({ chatStream }), {
      userMessage: "Please explain these notes.",
      history: [
        { id: "u1", role: "USER", content: "Earlier question", createdAt: new Date(1) },
        { id: "a1", role: "ASSISTANT", content: "Earlier answer", createdAt: new Date(2) }
      ]
    }));
    expect(sentMessages.at(-1)).toEqual({ role: "user", content: "Please explain these notes." });
  });

  it("does not duplicate the current user message when history ends with it", async () => {
    let sentMessages: Array<{ role: string; content: string }> = [];
    const chatStream = vi.fn(async (options: { messages: Array<{ role: string; content: string }> }) => {
      sentMessages = options.messages.map((message) => ({ ...message }));
      return { content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] };
    });
    await runAgentTurn(input(fakeClient({ chatStream }), {
      userMessage: "hi",
      history: [
        { id: "a1", role: "ASSISTANT", content: "Earlier answer", createdAt: new Date(1) },
        { id: "u1", role: "USER", content: "hi", createdAt: new Date(2) }
      ]
    }));
    expect(sentMessages.filter((message) => message.role === "user")).toEqual([{ role: "user", content: "hi" }]);
  });
});
