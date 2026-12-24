import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listModelRoles: vi.fn(),
  saveModelRole: vi.fn(),
  recordAuditEvent: vi.fn(),
  listModels: vi.fn()
}));

vi.mock("@fuse/database", () => ({
  listModelRoles: mocks.listModelRoles,
  saveModelRole: mocks.saveModelRole,
  recordAuditEvent: mocks.recordAuditEvent
}));

vi.mock("@fuse/ollama", () => ({
  OllamaClient: class {
    listModels = mocks.listModels;
  }
}));

vi.mock("@fuse/config", () => ({
  loadEnv: () => ({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" })
}));

import { GET, PUT } from "./route";

const ORIGIN = "http://localhost:3210";

function putRequest(body: unknown, origin = ORIGIN): Request {
  return new Request(`${ORIGIN}/api/v1/models/roles`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body)
  });
}

describe("/api/v1/models/roles", () => {
  beforeEach(() => {
    mocks.listModelRoles.mockReset();
    mocks.saveModelRole.mockReset();
    mocks.recordAuditEvent.mockReset();
    mocks.listModels.mockReset();

    mocks.listModelRoles.mockResolvedValue([
      { role: "primary", modelName: "legacy:latest", enabled: true, requiredCapabilities: ["completion", "tools"] }
    ]);
    mocks.listModels.mockResolvedValue([
      { name: "alpha:latest", capabilities: ["completion", "tools"] },
      { name: "legacy:latest", capabilities: ["completion"] }
    ]);
    mocks.saveModelRole.mockImplementation(async (role: string, modelName: string | null, enabled: boolean) => ({
      role,
      modelName,
      enabled,
      requiredCapabilities: []
    }));
    mocks.recordAuditEvent.mockResolvedValue(undefined);
  });

  it("GET returns stored roles", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(await mocks.listModelRoles.mock.results[0]!.value);
  });

  it("saves and audits only the supplied role without validating unrelated roles", async () => {
    const response = await PUT(
      putRequest({ roles: [{ role: "fast", modelName: "legacy:latest", enabled: true }] })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { role: "fast", modelName: "legacy:latest", enabled: true, requiredCapabilities: [] }
    ]);
    expect(mocks.saveModelRole).toHaveBeenCalledTimes(1);
    expect(mocks.saveModelRole).toHaveBeenCalledWith("fast", "legacy:latest", true);
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      actor: "user",
      action: "model_roles_updated",
      targetType: "model_role",
      metadata: { roles: [{ role: "fast", modelName: "legacy:latest", enabled: true }] }
    });
  });

  it("allows saving a disabled role with an incompatible existing assignment", async () => {
    const response = await PUT(
      putRequest({ roles: [{ role: "primary", modelName: "legacy:latest", enabled: false }] })
    );
    expect(response.status).toBe(200);
    expect(mocks.saveModelRole).toHaveBeenCalledWith("primary", "legacy:latest", false);
  });

  it("rejects an enabled role whose model lacks required capabilities without saving", async () => {
    const response = await PUT(
      putRequest({ roles: [{ role: "primary", modelName: "legacy:latest", enabled: true }] })
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "MODEL_CAPABILITY_MISMATCH" } });
    expect(mocks.saveModelRole).not.toHaveBeenCalled();
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled();
  });

  it.each([
    ["empty roles", { roles: [] }],
    ["unknown role", { roles: [{ role: "unknown", modelName: null, enabled: false }] }],
    ["missing enabled", { roles: [{ role: "fast", modelName: null }] }],
    ["unknown top-level key", { roles: [{ role: "fast", modelName: null, enabled: false }], extra: true }]
  ])("rejects invalid payload (%s) with 422 INVALID_ROLES", async (_name, body) => {
    const response = await PUT(putRequest(body));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_ROLES" } });
    expect(mocks.saveModelRole).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutations with 403", async () => {
    const response = await PUT(
      putRequest({ roles: [{ role: "fast", modelName: null, enabled: false }] }, "http://evil.example")
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "CROSS_ORIGIN" } });
    expect(mocks.saveModelRole).not.toHaveBeenCalled();
  });

  it("maps model listing or persistence failures to a sanitized 503", async () => {
    mocks.listModels.mockRejectedValueOnce(new Error("connect ECONNREFUSED http://secret@127.0.0.1:11434"));
    const response = await PUT(
      putRequest({ roles: [{ role: "fast", modelName: null, enabled: false }] })
    );
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({ error: { code: "ROLE_SAVE_FAILED", message: "Could not save model roles." } });
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
  });
});
