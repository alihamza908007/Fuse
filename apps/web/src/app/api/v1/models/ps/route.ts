import { totalmem } from "node:os";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";
import { buildModelWarnings, classifyMemoryPressure } from "../../../../../lib/model-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const client = new OllamaClient({ baseUrl: loadEnv().OLLAMA_BASE_URL });
    const running = await client.listRunning();
    const totalSizeBytes = running.reduce((sum, model) => sum + model.sizeBytes, 0);
    const totalVramBytes = running.reduce((sum, model) => sum + model.sizeVramBytes, 0);
    const systemMemoryBytes = totalmem();
    const pressure = classifyMemoryPressure(totalSizeBytes, systemMemoryBytes);
    const warnings = buildModelWarnings(running, pressure);
    return Response.json({ models: running, totalSizeBytes, totalVramBytes, systemMemoryBytes, pressure, warnings });
  } catch {
    return Response.json(
      { error: { code: "OLLAMA_OFFLINE", message: "Ollama is not reachable. Start Ollama and try again." } },
      { status: 503 }
    );
  }
}
