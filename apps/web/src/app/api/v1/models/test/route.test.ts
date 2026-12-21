import { beforeEach, describe, expect, it, vi } from "vitest";

const { chatMock, listModelRolesMock } = vi.hoisted(() => ({
  chatMock: vi.fn(),
  listModelRolesMock: vi.fn()
}));

vi.mock("@fuse/ollama", () => ({
  OllamaClient: class {
    chat = chatMock;
  }
}));
vi.mock("@fuse/database", () => ({
  listModelRoles: listModelRolesMock
}));
vi.mock("@fuse/config", () => ({
  loadEnv: () => ({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" })
}));

import { POST } from "./route";

const ROLES = [
  { role: "primary", modelName: "m1", enabled: true, requiredCapabilities: ["completion", "tools"] },
  { role: "fast", modelName: null, enabled: false, requiredCapabilities: ["completion"] },
  { role: "embedding", modelName: "embed", enabled: true, requiredCapabilities: ["embedding"] }
];

function postRequest(body: unknown, origin = "http://localhost:3210"): Request {
  return new Request("http://localhost:3210/api/v1/models/test", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body)
  });
}

describe("POST /api/v1/models/test", () => {
  beforeEach(() => {
    chatMock.mockReset();
    listModelRolesMock.mockReset();
    listModelRolesMock.mockResolvedValue(ROLES);
  });

  it("tests the model assigned to an enabled role", async () => {
    chatMock.mockResolvedValue({ content: "OK", promptTokens: null, completionTokens: null, toolCalls: [] });

    const response = await POST(postRequest({ role: "primary" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, model: "m1", role: "primary", reply: "OK" });
    expect(typeof body.latencyMs).toBe("number");
    expect(chatMock).toHaveBeenCalledTimes(1);
    const [model, messages, signal] = chatMock.mock.calls[0]!;
    expect(model).toBe("m1");
    expect(messages).toEqual([{ role: "user", content: "Reply with the single word OK." }]);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("tests a specific requested model without a role", async () => {
    chatMock.mockResolvedValue({ content: "OK", promptTokens: null, completionTokens: null, toolCalls: [] });

    const response = await POST(postRequest({ model: "m2" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, model: "m2", reply: "OK" });
    expect(body).not.toHaveProperty("role");
    expect(chatMock.mock.calls[0]?.[0]).toBe("m2");
  });

  it("returns 422 MODEL_ROLE_UNASSIGNED when the role has no enabled model", async () => {
    const response = await POST(postRequest({ role: "fast" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "MODEL_ROLE_UNASSIGNED" } });
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("returns 422 MODEL_NOT_TESTABLE for roles without completion capability", async () => {
    const response = await POST(postRequest({ role: "embedding" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "MODEL_NOT_TESTABLE" } });
    expect(chatMock).not.toHaveBeenCalled();
  });

  it.each([
    ["both role and model", { role: "primary", model: "m2" }],
    ["neither role nor model", {}],
    ["unknown keys", { model: "m2", extra: true }],
    ["empty model", { model: "   " }]
  ])("returns 422 INVALID_MODEL_TEST for %s", async (_name, body) => {
    const response = await POST(postRequest(body));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_MODEL_TEST" } });
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("returns 403 CROSS_ORIGIN for cross-origin requests", async () => {
    const response = await POST(postRequest({ model: "m2" }, "http://evil.example"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("truncates long replies to 200 characters", async () => {
    chatMock.mockResolvedValue({ content: "x".repeat(500), promptTokens: null, completionTokens: null, toolCalls: [] });

    const response = await POST(postRequest({ model: "m2" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reply).toBe("x".repeat(200));
  });

  it("returns 502 MODEL_TEST_FAILED on timeout or generic failure without leaking details", async () => {
    chatMock.mockRejectedValue(new Error("The operation was aborted due to timeout at http://127.0.0.1:11434"));
    const response = await POST(postRequest({ model: "m2" }));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "MODEL_TEST_FAILED" } });
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");

    chatMock.mockRejectedValue(new Error("unexpected upstream failure"));
    const second = await POST(postRequest({ model: "m2" }));
    expect(second.status).toBe(502);
    expect(await second.json()).toMatchObject({ error: { code: "MODEL_TEST_FAILED" } });
  });

  it("returns 404 MODEL_NOT_FOUND when Ollama reports a missing model", async () => {
    chatMock.mockRejectedValue(new Error("Ollama returned status 404."));
    const response = await POST(postRequest({ model: "missing:latest" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "MODEL_NOT_FOUND" } });
  });

  it("returns 503 OLLAMA_OFFLINE when Ollama is unreachable", async () => {
    chatMock.mockRejectedValue(new Error("fetch failed"));
    const response = await POST(postRequest({ model: "m2" }));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: { code: "OLLAMA_OFFLINE", message: "Ollama is not reachable. Start Ollama and try again." }
    });
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
  });
});
