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
});
