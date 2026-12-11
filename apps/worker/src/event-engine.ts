import { db, recordAuditEvent } from "@fuse/database";
import type { Task } from "@fuse/database";
import { CreateTaskInputSchema, type CreateTaskInput } from "@fuse/contracts";
import { createTask as createTaskService } from "../../web/src/lib/tasks";
import { createNotification } from "./notification-delivery";

export interface EventEngineDeps {
  createTask?: (input: CreateTaskInput) => Promise<Task>;
  inspectModel?: (model: string) => Promise<{ capabilities: string[] }>;
  enqueue?: (taskId: string, priority: number) => Promise<unknown>;
  now?: Date;
}

export interface EventEngineResult {
  processed: number;
  failed: number;
}

/** A PROCESSING event older than this is assumed to belong to a crashed worker. */
const STALE_PROCESSING_MS = 5 * 60 * 1000;
/** Engine-requested approvals expire after 24 hours, matching task approvals. */
const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

type RuleParams = {
  instruction?: string;
  title?: string;
  priority?: number;
  severity?: "INFO" | "WARNING" | "ERROR";
  reason?: string;
  message?: string;
};

function parseParams(value: unknown): RuleParams {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const params: RuleParams = {};
  if (typeof raw.instruction === "string") params.instruction = raw.instruction;
  if (typeof raw.title === "string") params.title = raw.title;
  if (typeof raw.priority === "number" && Number.isInteger(raw.priority)) params.priority = raw.priority;
  if (raw.severity === "INFO" || raw.severity === "WARNING" || raw.severity === "ERROR") params.severity = raw.severity;
  if (typeof raw.reason === "string") params.reason = raw.reason;
  if (typeof raw.message === "string") params.message = raw.message;
  return params;
}

function ruleMatches(match: unknown, event: { sourceType: string; sourceId: string; kind: string; status: string }): boolean {
  if (match === null || match === undefined) return true;
  if (typeof match !== "object" || Array.isArray(match)) return false;
  const fields = match as Record<string, unknown>;
  return Object.entries(fields).every(([key, value]) => {
    if (!(key in event)) return false;
    return (event as Record<string, unknown>)[key] === value;
  });
}

async function defaultInspectModel(model: string): Promise<{ capabilities: string[] }> {
  const { loadEnv } = await import("@fuse/config");
  const { OllamaClient } = await import("@fuse/ollama");
  const client = new OllamaClient({ baseUrl: loadEnv().OLLAMA_BASE_URL, timeoutMs: 30_000 });
  return client.inspectModel(model);
}

/**
 * Deterministic decision engine for SystemEvents.
 * Events move PENDING -> PROCESSING (atomic claim) -> PROCESSED | FAILED.
 * Rules are matched in descending priority order; the first match wins.
 * Events with no matching rule are marked PROCESSED with the IGNORE action.
 */
export async function processSystemEvents(deps?: EventEngineDeps): Promise<EventEngineResult> {
  const now = deps?.now ?? new Date();
  const rules = await db.automationRule.findMany({ where: { enabled: true }, orderBy: [{ priority: "desc" }, { createdAt: "asc" }] });
  const createTaskFn =
    deps?.createTask ??
    ((input: CreateTaskInput) => createTaskService(input, { inspectModel: deps?.inspectModel ?? defaultInspectModel, enqueue: deps?.enqueue }));

  let processed = 0;
  let failed = 0;

  const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS);
  for (;;) {
    const candidate = await db.systemEvent.findFirst({
      where: {
        OR: [
          { status: "PENDING" },
          { status: "PROCESSING", claimedAt: { lt: staleBefore } },
          { status: "PROCESSING", claimedAt: null, createdAt: { lt: staleBefore } }
        ]
      },
      orderBy: { createdAt: "asc" }
    });
    if (!candidate) break;
    const claimed =
      candidate.status === "PENDING"
        ? await db.systemEvent.updateMany({ where: { id: candidate.id, status: "PENDING" }, data: { status: "PROCESSING", claimedAt: now } })
        : await db.systemEvent.updateMany({ where: { id: candidate.id, status: "PROCESSING", claimedAt: candidate.claimedAt }, data: { claimedAt: now } });
    if (claimed.count === 0) continue;

    const event = await db.systemEvent.findUniqueOrThrow({ where: { id: candidate.id } });
    const rule = rules.find((row) => ruleMatches(row.match, event));

    try {
      let result: unknown = {};
      if (rule) {
        const params = parseParams(rule.params);
        switch (rule.action) {
          case "IGNORE":
            break;
          case "STORE": {
            const stored = await db.proactivityStoredIntent.findFirst({ where: { ruleId: rule.id, sourceId: event.sourceId, kind: event.kind } });
            if (!stored) {
              await db.proactivityStoredIntent.create({
                data: {
                  ruleId: rule.id,
                  sourceId: event.sourceId,
                  kind: event.kind,
                  payload: { sourceType: event.sourceType, eventId: event.id }
                }
              });
            }
            break;
          }
          case "CREATE_TASK": {
            const input = CreateTaskInputSchema.parse({
              instruction: params.instruction ?? `Follow up on ${event.sourceType} ${event.sourceId} (${event.kind}).`,
              title: params.title,
              priority: params.priority ?? 0,
              idempotencyKey: `system-event:${event.id}`
            });
            const task = await createTaskFn(input);
            result = { taskId: task.id };
            break;
          }
          case "RECOMMEND":
            await createNotification(
              {
                dedupeKey: `${event.id}:recommend`,
                severity: "INFO",
                title: params.title ?? "Recommendation",
                message: params.message ?? `Consider acting on ${event.kind} from ${event.sourceType} ${event.sourceId}.`
              },
              { now }
            );
            break;
          case "NOTIFY":
            await createNotification(
              {
                dedupeKey: `${event.id}:notify`,
                severity: params.severity ?? "WARNING",
                title: params.title ?? "Proactivity alert",
                message: params.message ?? `${event.kind} occurred for ${event.sourceType} ${event.sourceId}.`
              },
              { now }
            );
            break;
          case "REQUEST_APPROVAL": {
            const existingApproval = await db.approval.findFirst({
              where: { kind: "ARTIFACT_WRITE", payload: { path: ["eventId"], equals: event.id } }
            });
            if (existingApproval) {
              result = { approvalId: existingApproval.id };
              break;
            }
            const approval = await db.approval.create({
              data: {
                kind: "ARTIFACT_WRITE",
                status: "PENDING",
                payload: { eventId: event.id, sourceType: event.sourceType, sourceId: event.sourceId, kind: event.kind },
                reason: params.reason ?? null,
                expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS)
              }
            });
            await recordAuditEvent({
              actor: "worker",
              action: "proactivity_approval_requested",
              targetType: "approval",
              targetId: approval.id,
              metadata: { eventId: event.id, ruleId: rule.id }
            });
            result = { approvalId: approval.id };
            break;
          }
        }
      }

      await db.systemEvent.update({
        where: { id: event.id },
        data: {
          status: "PROCESSED",
          action: rule?.action ?? null,
          matchedRuleId: rule?.id ?? null,
          result: (result ?? {}) as never,
          processedAt: new Date()
        }
      });
      processed += 1;
    } catch (error) {
      await db.systemEvent.update({
        where: { id: event.id },
        data: {
          status: "FAILED",
          action: rule?.action ?? null,
          matchedRuleId: rule?.id ?? null,
          result: { error: error instanceof Error ? error.message : "Unknown error" } as never,
          processedAt: new Date()
        }
      });
      failed += 1;
    }
  }

  return { processed, failed };
}
