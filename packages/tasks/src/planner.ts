import * as z from "zod";
import { db } from "@fuse/database";
import { OllamaClient } from "@fuse/ollama";

const PlanSchema = z.object({
  goal: z.string().trim().min(1).max(400),
  steps: z.array(z.object({
    title: z.string().trim().min(1).max(120),
    instruction: z.string().trim().min(1).max(4_000)
  })).min(1).max(7)
});

export type PlanStep = { title: string; instruction: string };

export async function planTask(input: { instruction: string; client: OllamaClient; signal?: AbortSignal }): Promise<PlanStep[]> {
  const fast = await db.modelRole.findUnique({ where: { role: "FAST" } });
  const primary = fast?.enabled && fast.modelName ? null : await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
  const modelName = fast?.enabled && fast.modelName ? fast.modelName : primary?.enabled ? primary.modelName : null;
  if (!modelName) return [{ title: "Do the task", instruction: input.instruction }];

  try {
    const response = await input.client.chat(modelName, [
      { role: "system", content: "Plan the user's goal as 1 to 7 sequential, actionable steps. Return JSON only with {goal, steps:[{title,instruction}]}. Keep the goal and step text concise; do not include hidden reasoning." },
      { role: "user", content: input.instruction }
    ], input.signal, { format: "json" });
    return PlanSchema.parse(JSON.parse(response.content)).steps;
  } catch {
    return [{ title: "Do the task", instruction: input.instruction }];
  }
}
