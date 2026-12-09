import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "pg-boss";
import { db } from "../../packages/database/src";
import type { OllamaClient } from "../../packages/ollama/src";
import type { AgentRunJobData } from "../../packages/queue/src";
import { handleAgentRun } from "../../apps/worker/src/run-handler";

function job(runId: string): Job<AgentRunJobData> {
  return { id: "job-1", name: "agent-run", data: { runId }, signal: new AbortController().signal } as unknown as Job<AgentRunJobData>;
}

function fakeOllama(): OllamaClient {
  return {
    inspectModel: vi.fn().mockResolvedValue({ name: "fake", capabilities: ["completion"] }),
    chat: vi.fn().mockResolvedValue({ content: "[]", promptTokens: 1, completionTokens: 1, toolCalls: [] }),
    chatStream: vi.fn(),
    listModels: vi.fn().mockResolvedValue([]),
    checkConnection: vi.fn()
  } as unknown as OllamaClient;
}

async function seedRun() {
  const conversation = await db.conversation.create({ data: { title: "t" } });
  const message = await db.message.create({ data: { conversationId: conversation.id, role: "USER", content: "hello" } });
  const run = await db.agentRun.create({ data: { conversationId: conversation.id, userMessageId: message.id } });
  return { conversation, message, run };
}

const deps = () => ({
  workerId: "worker-test",
  ollama: fakeOllama(),
  proposeMemories: vi.fn().mockResolvedValue(0),
  summarize: vi.fn().mockResolvedValue(undefined)
});

beforeEach(async () => {
  await db.conversation.deleteMany();
  await db.modelRole.deleteMany();
  await db.modelRole.create({ data: { role: "PRIMARY", modelName: "fake-model", enabled: true } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("handleAgentRun", () => {
  it("acks without writing when the run claim is stale", async () => {
    const { run } = await seedRun();
    await db.agentRun.update({ where: { id: run.id }, data: { status: "RUNNING", workerId: "other", claimGeneration: 1 } });
    const before = await db.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    await handleAgentRun(job(run.id), deps());
    const after = await db.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("RUNNING");
    expect(after.claimGeneration).toBe(before.claimGeneration);
    expect(await db.message.count({ where: { conversationId: run.conversationId, role: "ASSISTANT" } })).toBe(0);
  });

  it("resets a retryable failure to QUEUED", async () => {
    const { run } = await seedRun();
    const handlerDeps = { ...deps(), runTurn: vi.fn().mockRejectedValue(new Error("provider down")) };
    await expect(handleAgentRun(job(run.id), handlerDeps as never)).rejects.toThrow("provider down");
    const after = await db.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("QUEUED");
    expect(after.workerId).toBeNull();
    expect(after.error).toContain("provider down");
    expect(await db.message.count({ where: { conversationId: run.conversationId, role: "ASSISTANT" } })).toBe(0);
  });

  it("persists the assistant message on success", async () => {
    const { run } = await seedRun();
    const handlerDeps = {
      ...deps(),
      runTurn: vi.fn().mockResolvedValue({ content: "answer", promptTokens: 2, completionTokens: 3, citations: [], toolCalls: 0, toolResults: [] })
    };
    await handleAgentRun(job(run.id), handlerDeps as never);
    const after = await db.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("COMPLETED");
    expect(after.promptTokens).toBe(2);
    expect(after.completionTokens).toBe(3);
    const assistant = await db.message.findFirstOrThrow({ where: { conversationId: run.conversationId, role: "ASSISTANT" } });
    expect(assistant.content).toBe("answer");
    expect(handlerDeps.proposeMemories).toHaveBeenCalled();
  });
});
