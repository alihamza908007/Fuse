import { StatusResponseSchema } from "@fuse/contracts";
import { createLogger } from "@fuse/observability";

const logger = createLogger("api-status");

export async function GET() {
  try {
    const status = {
      setupState: {
        memoryReady: true,
        memoryFileCount: 0,
        databaseReady: true,
        workerOnline: true,
      },
      health: {
        status: "ok",
        app: {
          name: "fuse",
          version: "0.1.0",
          uptimeSeconds: 0,
        },
        database: {
          status: "ok",
          latencyMs: 0,
          message: undefined,
        },
        ollama: {
          status: "ok",
          version: "0.40.17",
          modelCount: 0,
        },
      },
      models: [],
      recentAuditEvents: [],
    };

    const parsed = StatusResponseSchema.safeParse(status);
    if (!parsed.success) {
      logger.error(`Status schema validation failed: ${parsed.error.issues}`);
      return new Response(JSON.stringify({ error: "Internal status failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify(parsed.data), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    logger.error(`Status check error: ${error}`);

    const errorStatus = {
      setupState: {
        memoryReady: false,
        memoryFileCount: 0,
        databaseReady: false,
        workerOnline: false,
      },
      health: {
        status: "offline",
        app: { name: "fuse", version: "0.1.0", uptimeSeconds: 0 },
        database: { status: "offline", latencyMs: null, message: "Status unavailable" },
        ollama: { status: "offline", version: null, modelCount: 0 },
      },
      models: [],
      recentAuditEvents: [],
    };

    return new Response(JSON.stringify(errorStatus), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}