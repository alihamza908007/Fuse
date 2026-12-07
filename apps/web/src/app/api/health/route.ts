import { HealthStatusSchema } from "@fuse/contracts";
import { createLogger } from "@fuse/observability";

const logger = createLogger("api-health");

export async function GET() {
  try {
    const health = {
      status: "ok" as const,
      app: {
        name: "fuse",
        version: "0.1.0",
        uptimeSeconds: 0,
      },
      database: {
        status: "ok" as const,
        latencyMs: 0,
        message: undefined,
      },
      ollama: {
        status: "ok" as const,
        version: "0.40.17",
        modelCount: 0,
      },
    };

    const parsed = HealthStatusSchema.safeParse(health);
    if (!parsed.success) {
      logger.error(`Health schema validation failed: ${parsed.error.issues}`);
      return new Response(JSON.stringify({ error: "Internal health check failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify(parsed.data), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    logger.error(`Health check error: ${error}`);

    const errorHealth = {
      status: "offline" as const,
      app: {
        name: "fuse",
        version: "0.1.0",
        uptimeSeconds: 0,
      },
      database: {
        status: "offline" as const,
        latencyMs: null,
        message: "Database unavailable",
      },
      ollama: {
        status: "offline" as const,
        version: null,
        modelCount: 0,
      },
    };

    return new Response(JSON.stringify(errorHealth), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}