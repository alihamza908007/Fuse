import * as z from "zod";
import { db } from "@fuse/database";
import type { OllamaClient, ChatMessage } from "@fuse/ollama";

export const MAX_PLAN_STEPS = 7;

export const PlanStepSchema = z.object({
  title: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(4_000)
});

export const TaskPlanSchema = z.object({
  goal: z.string().trim().min(1).max(400),
  steps: z.array(PlanStepSchema).min(1).max(MAX_PLAN_STEPS)
});

export type PlanStep = z.infer<typeof PlanStepSchema>;

export interface PlanTaskInput {
  instruction: string;
  client: OllamaClient;
  signal?: AbortSignal;
  /** Overrides the FAST/PRIMARY role lookup (used by tests). */
  modelName?: string;
}

async function resolvePlannerModel(): Promise<string | null> {
  const fast = await db.modelRole.findUnique({ where: { role: "FAST" } });
  if (fast?.enabled && fast.modelName) return fast.modelName;
  const primary = await db.modelRole.findUnique({ where: { role: "PRIMARY" } });
  return primary?.enabled && primary.modelName ? primary.modelName : null;
}

/**
 * Asks the FAST role (falling back to PRIMARY) for a 1–7 step plan. Any
 * failure — missing role, malformed JSON, invalid shape — degrades to a single
 * step that simply executes the task instruction. Planning never blocks a task.
 */
export async function planTask(input: PlanTaskInput): Promise<PlanStep[]> {
  const fallback: PlanStep[] = [{ title: "Do the task", instruction: input.instruction }];
  const model = input.modelName ?? (await resolvePlannerModel());
  if (!model) return fallback;

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You plan work for a local assistant. Return JSON matching {"goal": string, "steps": [{"title": string, "instruction": string}]} with 1-${MAX_PLAN_STEPS} sequential steps. Each instruction must be self-contained and executable by one agent turn. Do not call tools.`
    },
    { role: "user", content: input.instruction }
  ];

  try {
    const result = await input.client.chat(model, messages, input.signal, { format: "json" });
    const parsed = TaskPlanSchema.parse(JSON.parse(result.content));
    return parsed.steps;
  } catch {
    return fallback;
  }
}
