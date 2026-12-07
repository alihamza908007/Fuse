import { ModelInfoSchema } from "@fuse/contracts";
import { createLogger } from "@fuse/observability";

const logger = createLogger("api-models");

export async function GET() {
  try {
    // Return some default model info since we don't have Ollama integration yet
    const models = [
      {
        name: "bge-m3:latest",
        version: "latest",
        size: 0,
        capabilities: ["embedding"],
      },
      {
        name: "lfm3-omni:2b",
        version: "2b",
        size: 0,
        capabilities: ["chat"],
      },
    ];

    const parsed = ModelInfoSchema.safeParse(models);
    if (!parsed.success) {
      logger.error(`Model schema validation failed: ${parsed.error.issues}`);
      return new Response(JSON.stringify({ error: "Internal model list failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify(parsed.data), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    logger.error(`Model list error: ${error}`);

    const errorResponse = {
      error: { code: "MODEL_LIST_FAILED", message: "Failed to retrieve model list" },
    };

    return new Response(JSON.stringify(errorResponse), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}