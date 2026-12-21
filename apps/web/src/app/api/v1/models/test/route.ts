import { z } from "zod";
import { loadEnv } from "@fuse/config";
import { ModelRoleNameSchema, type ModelRoleName } from "@fuse/contracts";
import { listModelRoles } from "@fuse/database";
import { OllamaClient } from "@fuse/ollama";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEST_PROMPT = "Reply with the single word OK.";
const TEST_TIMEOUT_MS = 15_000;

const TestInput = z
  .object({
    role: ModelRoleNameSchema.optional(),
    model: z.string().trim().min(1).max(200).optional()
  })
  .strict()
  .refine((value) => Boolean(value.role) !== Boolean(value.model));

const ROLE_CAPABILITIES: Record<ModelRoleName, string[]> = {
  primary: ["completion", "tools"],
  fast: ["completion"],
  memory: ["completion"],
  embedding: ["embedding"],
  vision: ["vision"]
};

function errorResponse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function mapTestError(error: unknown): Response {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (/status 404\b/.test(message)) {
    return errorResponse(404, "MODEL_NOT_FOUND", "The requested model was not found in Ollama.");
  }
  if (/cancel|abort|timed out|timeout/.test(message)) {
    return errorResponse(
      502,
      "MODEL_TEST_FAILED",
      "The model test timed out or was cancelled. Try again with a smaller or faster model."
    );
  }
  if (/fetch failed|request failed|unreachable|econnrefused|connection|offline|network|socket/.test(message)) {
    return errorResponse(503, "OLLAMA_OFFLINE", "Ollama is not reachable. Start Ollama and try again.");
  }
  return errorResponse(502, "MODEL_TEST_FAILED", "The model test failed. Check that the model is available in Ollama and try again.");
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return errorResponse(403, "CROSS_ORIGIN", "Cross-origin request denied.");
  }
  const input = TestInput.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return errorResponse(422, "INVALID_MODEL_TEST", "Send exactly one of a role or a model name to test.");
  }

  const { role } = input.data;
  let model = input.data.model;

  if (role) {
    if (!ROLE_CAPABILITIES[role].includes("completion")) {
      return errorResponse(422, "MODEL_NOT_TESTABLE", `The ${role} role does not support completion test requests.`);
    }
    try {
      const roles = await listModelRoles();
      const assigned = roles.find((item) => item.role === role);
      if (!assigned || !assigned.enabled || !assigned.modelName) {
        return errorResponse(
          422,
          "MODEL_ROLE_UNASSIGNED",
          `Assign an enabled model to the ${role} role before testing it.`
        );
      }
      model = assigned.modelName;
    } catch {
      return errorResponse(503, "DATABASE_UNAVAILABLE", "Model roles are unavailable until the database is ready.");
    }
  }

  if (!model) {
    return errorResponse(422, "INVALID_MODEL_TEST", "Send exactly one of a role or a model name to test.");
  }

  const startedAt = Date.now();
  try {
    const client = new OllamaClient({ baseUrl: loadEnv().OLLAMA_BASE_URL, timeoutMs: TEST_TIMEOUT_MS });
    const result = await client.chat(
      model,
      [{ role: "user", content: TEST_PROMPT }],
      AbortSignal.timeout(TEST_TIMEOUT_MS)
    );
    return Response.json({
      ok: true,
      model,
      ...(role ? { role } : {}),
      latencyMs: Date.now() - startedAt,
      reply: result.content.trim().slice(0, 200)
    });
  } catch (error) {
    return mapTestError(error);
  }
}
