import { ModelInfoSchema } from "@fuse/contracts";
import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const models = await new OllamaClient({ baseUrl: loadEnv().OLLAMA_BASE_URL }).listModels();
    return Response.json(models.map((model) => ModelInfoSchema.parse(model)));
  } catch {
    return Response.json({ error: { code: "OLLAMA_OFFLINE", message: "Ollama is not reachable. Start Ollama and try again." } }, { status: 503 });
  }
}
