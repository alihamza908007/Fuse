import { db, type Prisma, type Task, type TaskStep } from "@fuse/database";
import {
  runAgentTurn,
  AgentToolInterrupt,
  type AgentHistoryMessage,
  type AgentTurnInput,
  type AgentTurnResult
} from "@fuse/agent";
import type { OllamaClient } from "@fuse/ollama";
import { withClaim, STALE_TASK_MS } from "./claim";
import { appendTaskLog } from "./log";
import { writeTaskCheckpoint } from "./checkpoint";
import { planTask, type PlanStep } from "./planner";
import { createWriteArtifactTool } from "./artifact-tool";

export type TaskExecutionOutcome = "COMPLETED" | "PAUSED" | "CANCELLED" | "RUNNING" | "FAILED";

export interface TaskExecutionInput {
  taskId: string;
  generation: number;
  workspaceRoot: string;
  retentionDays: number;
  approvalTtlHours: number;
  modelName: string;
  client: OllamaClient;
  linkedHistory: AgentHistoryMessage[];
  jobSignal?: AbortSignal;
  cancelSignal?: AbortSignal;
  runTurn?: (input: AgentTurnInput) => Promise<AgentTurnResult>;
  /** Test/injection seam: skip provider planning. */
  plan?: PlanStep[];
}

const MAX_PRIOR_OUTPUT_CHARS = 6_000;

export function buildStepPrompt(input: { task: Pick<Task, "title" | "instruction">; step: Pick<TaskStep, "ordinal" | "title" | "instruction">; priorOutputs: string[] }): string {
  const prior = input.priorOutputs.filter((output) => output.trim().length > 0).join("\n\n");
  return [
    `Task goal: ${input.task.instruction}`,
    `Step ${input.step.ordinal}: ${input.step.title}`,
    input.step.instruction,
    prior ? `Outputs from earlier steps:\n${prior}` : "",
    "Complete this step. You may read and search memory. To produce a deliverable file, call write_artifact with a relative path and the file content."
  ]
    .filter(Boolean)
    .join("\n\n");
}

function truncate(value: string, limit = MAX_PRIOR_OUTPUT_CHARS): string {
  return value.length > limit ? `${value.slice(0, limit)}\n…(truncated)` : value;
}

function abortError(): Error {
  const error = new Error("The task was aborted.");
  error.name = "AbortError";
  return error;
}

async function appendStepLog(tx: Prisma.TransactionClient, taskId: string, entry: {
  level: "info" | "warn" | "error";
  type: string;
  message: string;
  stepId?: string | null;
  data?: Prisma.InputJsonValue;
}): Promise<void> {
  const updated = await tx.task.update({
    where: { id: taskId },
    data: { logSequence: { increment: 1 } },
    select: { logSequence: true }
  });
  await tx.taskLog.create({
    data: {
      taskId,
      sequence: updated.logSequence,
      stepId: entry.stepId ?? null,
      level: entry.level,
      type: entry.type,
      message: entry.message,
      data: entry.data
    }
  });
}

/**
 * Executes a claimed task: plan if needed, then run each step as one agent
 * turn. Every write is fenced by the claim generation. Completed work is
 * checkpointed and never repeated; pause/cancel take effect between steps.
 */
export async function executeTask(input: TaskExecutionInput): Promise<TaskExecutionOutcome> {
  if (input.jobSignal?.aborted) return "RUNNING";

  const runTurn = input.runTurn ?? runAgentTurn;
  const task = await db.task.findUniqueOrThrow({ where: { id: input.taskId }, include: { steps: { orderBy: { ordinal: "asc" } } } });

  if (task.plan === null) {
    const plan = input.plan ?? (await planTask({ instruction: task.instruction, client: input.client, signal: input.jobSignal }));
    await withClaim(input.taskId, input.generation, async (tx) => {
      await tx.task.update({ where: { id: input.taskId }, data: { plan: plan as unknown as Prisma.InputJsonValue } });
      await tx.taskStep.createMany({
        data: plan.map((step, index) => ({
          taskId: input.taskId,
          ordinal: index + 1,
          title: step.title,
          instruction: step.instruction,
          status: "PENDING" as const
        })),
        skipDuplicates: true
      });
      await appendStepLog(tx, input.taskId, {
        level: "info",
        type: "task.plan.created",
        message: `Planned ${plan.length} step${plan.length === 1 ? "" : "s"}.`,
        data: { steps: plan.map((step) => step.title) }
      });
    });
  }

  let steps = await db.taskStep.findMany({ where: { taskId: input.taskId }, orderBy: { ordinal: "asc" } });
  const priorOutputs: string[] = [];

  for (const step of steps) {
    if (input.jobSignal?.aborted) return "RUNNING";

    const current = await db.task.findUniqueOrThrow({ where: { id: input.taskId } });
    if (current.cancelRequested) {
      await finalizeCancelled(input, step.id);
      return "CANCELLED";
    }
    if (current.pauseRequested) {
      await pauseTask(input, step.id, "Paused by the user.");
      return "PAUSED";
    }

    if (step.status === "COMPLETED") {
      if (step.output) priorOutputs.push(truncate(step.output));
      continue;
    }

    if (step.status === "RUNNING" || step.status === "WAITING_APPROVAL") {
      await db.taskStep.updateMany({ where: { id: step.id, status: { in: ["RUNNING", "WAITING_APPROVAL"] } }, data: { status: "PENDING" } });
    }

    await withClaim(input.taskId, input.generation, async (tx) => {
      await tx.taskStep.update({ where: { id: step.id }, data: { status: "RUNNING", startedAt: new Date(), error: null } });
      await appendStepLog(tx, input.taskId, {
        level: "info",
        type: "task.step.started",
        message: `Step ${step.ordinal}: ${step.title}`,
        stepId: step.id
      });
    });

    const prompt = buildStepPrompt({ task: current, step, priorOutputs });
    const signal = combineSignals(input.jobSignal, input.cancelSignal);
    const artifactTool = createWriteArtifactTool({
      taskId: input.taskId,
      stepId: step.id,
      generation: input.generation,
      workspaceRoot: input.workspaceRoot,
      retentionDays: input.retentionDays,
      approvalTtlHours: input.approvalTtlHours
    });

    let result: AgentTurnResult;
    try {
      result = await runTurn({
        runId: step.id,
        conversationId: current.conversationId ?? "task",
        modelName: input.modelName,
        toolsEnabled: true,
        userMessage: prompt,
        history: input.linkedHistory,
        client: input.client,
        signal,
        onEvent: async (type, data) => {
          if (type === "tool.started" || type === "tool.result" || type === "citation" || type === "retrieval.unavailable") {
            await appendTaskLog(input.taskId, input.generation, {
              level: type === "retrieval.unavailable" ? "warn" : "info",
              type,
              message: String(data.summary ?? data.name ?? type),
              stepId: step.id,
              data: data as Prisma.InputJsonValue
            });
          }
        },
        extraTools: [artifactTool],
        excludeTools: ["propose_memory"],
        metadata: { taskId: input.taskId, stepId: step.id }
      });
    } catch (error) {
      if (input.jobSignal?.aborted) return "RUNNING";
      if (error instanceof AgentToolInterrupt) {
        await withClaim(input.taskId, input.generation, async (tx) => {
          await tx.taskStep.update({ where: { id: step.id }, data: { status: "WAITING_APPROVAL" } });
          await tx.task.update({ where: { id: input.taskId }, data: { status: "PAUSED" } });
          await appendStepLog(tx, input.taskId, {
            level: "info",
            type: "approval.required",
            message: "The task is waiting for approval to write an artifact.",
            stepId: step.id,
            data: { approvalId: error.approvalId }
          });
        });
        await writeTaskCheckpoint(input.taskId, input.generation, step.id, {
          status: "PAUSED",
          stepId: step.id,
          stepStatus: "WAITING_APPROVAL",
          approvalId: error.approvalId
        });
        return "PAUSED";
      }
      if (input.cancelSignal?.aborted) {
        await withClaim(input.taskId, input.generation, async (tx) => {
          await tx.taskStep.update({ where: { id: step.id }, data: { status: "PENDING" } });
          await tx.task.update({ where: { id: input.taskId }, data: { status: "CANCELLED", completedAt: new Date() } });
          await appendStepLog(tx, input.taskId, {
            level: "warn",
            type: "task.cancelled",
            message: "Task cancelled.",
            stepId: step.id
          });
        });
        await writeTaskCheckpoint(input.taskId, input.generation, step.id, { status: "CANCELLED", stepId: step.id });
        return "CANCELLED";
      }
      const message = error instanceof Error ? error.message : "The step failed.";
      await withClaim(input.taskId, input.generation, async (tx) => {
        await tx.taskStep.update({ where: { id: step.id }, data: { status: "FAILED", error: message, completedAt: new Date() } });
        await tx.task.update({ where: { id: input.taskId }, data: { status: "PENDING", error: message } });
        await appendStepLog(tx, input.taskId, {
          level: "error",
          type: "task.step.failed",
          message,
          stepId: step.id
        });
      });
      await writeTaskCheckpoint(input.taskId, input.generation, step.id, { status: "FAILED", stepId: step.id, error: message });
      throw error;
    }

    const failedArtifact = [...result.toolResults].reverse().find((toolResult) => toolResult.name === "write_artifact");
    if (failedArtifact && failedArtifact.status === "failed") {
      const message = failedArtifact.summary || "Artifact write failed.";
      await withClaim(input.taskId, input.generation, async (tx) => {
        await tx.taskStep.update({ where: { id: step.id }, data: { status: "FAILED", error: message, output: result.content, completedAt: new Date() } });
        await tx.task.update({ where: { id: input.taskId }, data: { status: "PENDING", error: message } });
        await appendStepLog(tx, input.taskId, {
          level: "error",
          type: "task.step.failed",
          message,
          stepId: step.id
        });
      });
      await writeTaskCheckpoint(input.taskId, input.generation, step.id, { status: "FAILED", stepId: step.id, error: message });
      throw new Error(message);
    }

    await withClaim(input.taskId, input.generation, async (tx) => {
      await tx.taskStep.update({
        where: { id: step.id },
        data: { status: "COMPLETED", output: result.content, completedAt: new Date(), error: null }
      });
      await appendStepLog(tx, input.taskId, {
        level: "info",
        type: "task.step.completed",
        message: `Step ${step.ordinal} completed.`,
        stepId: step.id,
        data: { toolCalls: result.toolCalls }
      });
    });
    await writeTaskCheckpoint(input.taskId, input.generation, step.id, {
      status: "RUNNING",
      stepId: step.id,
      stepStatus: "COMPLETED",
      completedOrdinal: step.ordinal
    });
    if (result.content) priorOutputs.push(truncate(result.content));
    steps = steps.map((candidate) => (candidate.id === step.id ? { ...candidate, status: "COMPLETED" as const, output: result.content } : candidate));
  }

  const finalResult = [...priorOutputs].reverse().find((output) => output.trim().length > 0)?.trim() ?? null;
  await withClaim(input.taskId, input.generation, async (tx) => {
    await tx.task.update({
      where: { id: input.taskId },
      data: { status: "COMPLETED", result: finalResult, completedAt: new Date(), error: null }
    });
    await appendStepLog(tx, input.taskId, {
      level: "info",
      type: "task.completed",
      message: "Task completed.",
      data: { steps: steps.length }
    });
  });
  await writeTaskCheckpoint(input.taskId, input.generation, null, { status: "COMPLETED", steps: steps.length });
  return "COMPLETED";
}

function combineSignals(jobSignal?: AbortSignal, cancelSignal?: AbortSignal): AbortSignal {
  const signals = [jobSignal, cancelSignal].filter((signal): signal is AbortSignal => Boolean(signal));
  if (signals.length === 0) return new AbortController().signal;
  if (signals.length === 1) return signals[0]!;
  return AbortSignal.any(signals);
}

async function pauseTask(input: TaskExecutionInput, stepId: string | null, message: string): Promise<void> {
  await withClaim(input.taskId, input.generation, async (tx) => {
    await tx.task.update({ where: { id: input.taskId }, data: { status: "PAUSED", pauseRequested: false } });
    await appendStepLog(tx, input.taskId, { level: "info", type: "task.paused", message, stepId });
  });
  await writeTaskCheckpoint(input.taskId, input.generation, stepId, { status: "PAUSED", stepId });
}

async function finalizeCancelled(input: TaskExecutionInput, stepId: string | null): Promise<void> {
  await withClaim(input.taskId, input.generation, async (tx) => {
    await tx.taskStep.updateMany({
      where: { taskId: input.taskId, status: { in: ["PENDING", "RUNNING", "WAITING_APPROVAL", "FAILED"] } },
      data: { status: "SKIPPED" }
    });
    await tx.task.update({ where: { id: input.taskId }, data: { status: "CANCELLED", completedAt: new Date() } });
    await appendStepLog(tx, input.taskId, { level: "warn", type: "task.cancelled", message: "Task cancelled.", stepId });
  });
  await writeTaskCheckpoint(input.taskId, input.generation, stepId, { status: "CANCELLED", stepId });
}

export { abortError, STALE_TASK_MS };
