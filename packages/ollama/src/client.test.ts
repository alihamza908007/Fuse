// packages/ollama/src/client.test.ts
import { describe, expect, it, vi } from "vitest";
import { OllamaClient } from "./client";

describe("OllamaClient", () => {
  it("returns an offline status instead of throwing when Ollama is unreachable", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl, timeoutMs: 50 });

    const status = await client.checkConnection();
    expect(status.status).toBe("offline");
    expect(status.modelCount).toBe(0);
    expect(status.message).toMatch(/unreachable|connection/i);
  });

  it("maps installed model metadata and capabilities from tags plus show", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    const fetchImpl = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return json({
          models: [{
            name: "bge-m3:latest",
            size: 1157672605,
            modified_at: "2026-10-30T15:41:04.411Z",
            details: { parameter_size: "566.70M", quantization_level: "F16" }
          }]
        });
      }
      if (url.endsWith("/api/show")) {
        return json({
          capabilities: ["embedding"],
          model_info: { "general.context_length": 8192 },
          details: { parameter_size: "566.70M", quantization_level: "F16" }
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const models = await client.listModels();
    expect(models).toHaveLength(1);
    expect(models[0]?.name).toBe("bge-m3:latest");
    expect(models[0]?.contextLength).toBe(8192);
    expect(models[0]?.capabilities).toEqual(["embedding"]);
  });

  it("fails clearly on malformed JSON", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("not json", { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    await expect(client.listModels()).rejects.toThrow(/invalid response/i);
  });

  it("streams assistant deltas and returns final usage and native tool calls", async () => {
    const payload = [
      JSON.stringify({ message: { role: "assistant", content: "Need " }, done: false }),
      JSON.stringify({ message: { role: "assistant", content: "memory." }, done: false }),
      JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "search_memory", arguments: { query: "project status" } } }] }, prompt_eval_count: 80, eval_count: 12, done: true })
    ].join("\n") + "\n";
    const bytes = new TextEncoder().encode(payload);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes.slice(0, 17)); controller.enqueue(bytes.slice(17, 93)); controller.enqueue(bytes.slice(93)); controller.close(); }
    });
    const fetchImpl = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const deltas: string[] = [];
    const result = await client.chatStream({
      model: "local-model",
      messages: [{ role: "user", content: "Find context" }],
      onDelta: (delta) => deltas.push(delta)
    });
    expect(deltas.join("")).toBe("Need memory.");
    expect(result.content).toBe("Need memory.");
    expect(result.promptTokens).toBe(80);
    expect(result.completionTokens).toBe(12);
    expect(result.toolCalls[0]?.function).toEqual({ name: "search_memory", arguments: { query: "project status" } });
    const request = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(request.stream).toBe(true);
  });

  it("rejects without contacting Ollama when the caller signal is already aborted", async () => {
    const fetchImpl = vi.fn();
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const controller = new AbortController();
    controller.abort();

    await expect(client.chatStream({
      model: "local-model",
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal
    })).rejects.toThrow("Ollama request cancelled.");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lists running models from /api/ps and maps details", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      models: [{
        name: "gpt-oss:20b",
        model: "gpt-oss:20b",
        size: 12000000000,
        size_vram: 9000000000,
        digest: "abc",
        expires_at: "2026-12-21T12:00:00Z",
        details: { parameter_size: "20.9B", quantization_level: "MXFP4" }
      }]
    }), { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const running = await client.listRunning();
    expect(running).toEqual([{
      name: "gpt-oss:20b",
      sizeBytes: 12000000000,
      sizeVramBytes: 9000000000,
      digest: "abc",
      expiresAt: "2026-12-21T12:00:00.000Z",
      parameterSize: "20.9B",
      quantization: "MXFP4"
    }]);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("/api/ps");
  });

  it("rejects malformed /api/ps payloads", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    await expect(client.listRunning()).rejects.toThrow(/invalid response/i);
  });

  it.each([
    ["negative size", { models: [{ name: "x", size: -1 }] }],
    ["malformed date string", { models: [{ name: "x", size: 1, expires_at: "not-a-date" }] }],
    ["unparseable ISO date", { models: [{ name: "x", size: 1, expires_at: "2026-99-99T99:99:99Z" }] }],
    ["calendar overflow date", { models: [{ name: "x", size: 1, expires_at: "2026-02-31T00:00:00Z" }] }]
  ])("rejects /api/ps payload with %s", async (_name, payload) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    await expect(client.listRunning()).rejects.toThrow(/invalid response/i);
  });

  it("accepts low RFC3339 years and numeric zone offsets in /api/ps", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      models: [
        { name: "zero-time:latest", size: 1, expires_at: "0001-01-01T00:00:00Z" },
        { name: "epoch-zero:latest", size: 1, expires_at: "0000-01-01T00:00:00Z" },
        { name: "offset-plus:latest", size: 1, expires_at: "2026-12-21T12:00:00+02:00" },
        { name: "offset-minus:latest", size: 1, expires_at: "2026-12-21T12:00:00-05:00" }
      ]
    }), { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const running = await client.listRunning();
    expect(running.map((model) => model.expiresAt)).toEqual([
      "0001-01-01T00:00:00.000Z",
      "0000-01-01T00:00:00.000Z",
      "2026-12-21T10:00:00.000Z",
      "2026-12-21T17:00:00.000Z"
    ]);
  });

  it("maps missing /api/ps fields to null and numeric expiry to ISO", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      models: [
        { name: "minimal:latest", size: 1 },
        { name: "numeric:latest", size: 2, expires_at: 1700000000 }
      ]
    }), { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const running = await client.listRunning();
    expect(running[0]).toEqual({
      name: "minimal:latest",
      sizeBytes: 1,
      sizeVramBytes: 0,
      digest: null,
      expiresAt: null,
      parameterSize: null,
      quantization: null
    });
    expect(running[1]?.expiresAt).toBe(new Date(1700000000 * 1000).toISOString());
  });

  it("aborts an active stream when the caller cancels after headers arrive", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_input: string, init?: { signal?: AbortSignal }) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(encoder.encode(`${JSON.stringify({ message: { role: "assistant", content: "partial" } })}\n`));
          init?.signal?.addEventListener("abort", () => {
            streamController.error(new DOMException("Aborted", "AbortError"));
          }, { once: true });
          setTimeout(() => {
            try { streamController.close(); } catch { /* already closed */ }
          }, 25);
        }
      });
      return new Response(stream, { status: 200 });
    });
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const deltas: string[] = [];
    const pending = client.chatStream({
      model: "local-model",
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
      onDelta: (delta) => {
        deltas.push(delta);
        controller.abort();
      }
    });

    await expect(pending).rejects.toThrow("Ollama request cancelled.");
    expect(deltas).toEqual(["partial"]);
  });
});
