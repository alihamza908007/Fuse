import { beforeEach, describe, expect, it, vi } from "vitest";

const { listRunningMock } = vi.hoisted(() => ({ listRunningMock: vi.fn() }));

vi.mock("@fuse/ollama", () => ({
  OllamaClient: class {
    listRunning = listRunningMock;
  }
}));
vi.mock("@fuse/config", () => ({
  loadEnv: () => ({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" })
}));

import { GET } from "./route";

describe("GET /api/v1/models/ps", () => {
  beforeEach(() => {
    listRunningMock.mockReset();
  });

  it("returns running models with totals, pressure and warnings", async () => {
    listRunningMock.mockResolvedValue([
      {
        name: "gpt-oss:20b",
        sizeBytes: 1000,
        sizeVramBytes: 600,
        digest: "abc",
        expiresAt: "2026-12-21T12:00:00.000Z",
        parameterSize: "20.9B",
        quantization: "MXFP4"
      },
      {
        name: "small:latest",
        sizeBytes: 2000,
        sizeVramBytes: 1200,
        digest: null,
        expiresAt: null,
        parameterSize: "566.70M",
        quantization: "F16"
      }
    ]);

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.models).toHaveLength(2);
    expect(body.models[0].name).toBe("gpt-oss:20b");
    expect(body.totalSizeBytes).toBe(3000);
    expect(body.totalVramBytes).toBe(1800);
    expect(typeof body.systemMemoryBytes).toBe("number");
    expect(body.systemMemoryBytes).toBeGreaterThan(0);
    expect(["low", "elevated", "high"]).toContain(body.pressure);
    expect(Array.isArray(body.warnings)).toBe(true);
  });

  it("returns 503 OLLAMA_OFFLINE without leaking the endpoint when Ollama fails", async () => {
    listRunningMock.mockRejectedValue(new Error("Failed to reach http://127.0.0.1:11434/api/ps"));

    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "OLLAMA_OFFLINE", message: "Ollama is not reachable. Start Ollama and try again." }
    });
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
  });

  it("returns 503 OLLAMA_OFFLINE for an invalid running-model payload", async () => {
    listRunningMock.mockRejectedValue(new Error("Ollama returned an invalid response."));

    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "OLLAMA_OFFLINE" } });
  });
});
