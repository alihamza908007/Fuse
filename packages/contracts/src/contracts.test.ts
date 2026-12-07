// packages/contracts/src/contracts.test.ts
import { describe, expect, it } from "vitest";
import { HealthStatusSchema } from "./health";
import { ModelInfoSchema, ModelRoleNameSchema } from "./models";

describe("contracts", () => {
  it("parses a degraded health response without exposing Ollama config", () => {
    const health = HealthStatusSchema.parse({
      status: "degraded",
      app: { name: "fuse", version: "0.1.0", uptimeSeconds: 10 },
      database: { status: "ok", latencyMs: 2, message: undefined },
      ollama: {
        status: "offline",
        version: null,
        modelCount: 0,
        latencyMs: null,
        message: "Ollama is not reachable at the configured local endpoint."
      },
      worker: { status: "offline", lastSeenAt: null, message: "No heartbeat yet." },
      memory: { status: "ok", fileCount: 8, message: undefined },
      checkedAt: "2026-12-07T08:00:00.000Z"
    });

    expect(health.status).toBe("degraded");
    expect(JSON.stringify(health)).not.toContain("11434");
    expect(JSON.stringify(health)).not.toContain("127.0.0.1");
  });

  it("normalises Ollama model capabilities and sizes", () => {
    const model = ModelInfoSchema.parse({
      name: "bge-m3:latest",
      sizeBytes: 1157672605,
      modifiedAt: "2026-10-30T15:41:04.411Z",
      capabilities: ["embedding"],
      contextLength: 8192,
      parameterSize: "566.70M",
      quantization: "F16"
    });

    expect(model.capabilities).toEqual(["embedding"]);
    expect(ModelRoleNameSchema.parse("embedding")).toBe("embedding");
  });
});
