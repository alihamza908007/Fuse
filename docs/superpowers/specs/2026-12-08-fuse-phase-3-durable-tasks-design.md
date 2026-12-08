# FUSE Phase 3 — Durable Tasks Design

**Status:** Proposed
**Date:** 2026-12-08
**Owner:** Bob
**Related:** [`2026-12-07-fuse-design.md`](./2026-12-07-fuse-design.md) §9, §11–§14, §19; [`2026-12-07-fuse-phase-2-conversation-agent.md`](../plans/2026-12-07-fuse-phase-2-conversation-agent.md)

---

## 1. Intent and why

Phase 2 made conversations durable: a chat request becomes an `AgentRun`, a worker executes it, and the browser streams the result over SSE. Phase 3 makes **work** durable in the same way.

The user should be able to say “do this for me” and close the tab. The task keeps running, survives a worker restart, can be paused, resumed, cancelled or retried, and leaves an inspectable trail of steps, checkpoints, logs and artifacts. Without this, FUSE is a chat app that happens to have tools; with it, FUSE becomes an agent that finishes things.

Success looks like: a task created from a conversation runs to completion in the background, produces files only inside its approved workspace directory, survives `SIGKILL` of the worker and resumes from its last completed step, and can be inspected step by step in a Task Center.

---

## 2. What exists today

- **pnpm monorepo**: `apps/web` (Next.js App Router), `apps/worker` (tsx process), packages `agent`, `config`, `contracts`, `database`, `memory`, `observability`, `ollama`.
- **PostgreSQL 17 + pgvector** in Docker Compose project `fuse`. Prisma 6.19 owns the `public` schema; five migrations are applied to `fuse` and the isolated `fuse_test`.
- **Agent runtime** (`packages/agent/src/runtime.ts`): `runAgentTurn` builds context, retrieves memory, plans complex requests, streams deltas, and runs a bounded native tool loop. Tools today are memory read/search/propose, read-only workspace tools and Ollama inspection tools.
- **Worker** (`apps/worker/src/index.ts`): polls `AgentRun` rows every second, claims one with an atomic `updateMany`, runs it with a heartbeat and cancellation poll, persists the assistant message and token usage, then proposes memories and summarizes. Stale runs are requeued; attempts are capped.
- **Conversations**: streaming, stop, regenerate, branch-aware history, Markdown rendering.
- **Setup** already creates `~/Desktop/Fuse-Workspace/` and records it as an `ApprovedRoot` with mode `ARTIFACT_WRITE`.
- **Not built yet**: `Task`, `TaskStep`, `TaskCheckpoint`, `TaskLog`, `Artifact`, `Approval` tables; pg-boss; Task Center; artifact writes; approvals. `packages/agent/src/loop.ts` and `checkpoint.ts` are unused file-based stubs and will be superseded.

---

## 3. Goals

1. Create a task from chat or from the Task Center, with a natural-language instruction and an optional conversation link.
2. Execute tasks in the worker as a sequence of persisted, checkpointed steps.
3. Recover unfinished tasks after a worker crash or restart, resuming from the last completed step.
4. Pause, resume, cancel and retry tasks with clear, enforced state transitions.
5. Produce artifacts only inside `FUSE_WORKSPACE_DIR/<taskId>/`, behind an explicit approval, with SHA-256 checksums and retention.
6. Show a Task Center with status lanes, steps, checkpoints, logs, artifacts and approvals; link tasks back to conversations.
7. Use **pg-boss** for durable delivery of both task and agent-run jobs, with retries, backoff, expiration, heartbeat and dead-letter handling.
8. Keep the database as the source of truth: a job payload is only an identifier; all progress lives in tables.

## 4. Non-goals

- Scheduling, reminders, heartbeats, standing instructions and event rules (Phase 5).
- Skills and MCP tools (Phase 6).
- Dreaming/consolidation (Phase 4).
- Multi-user accounts, cloud sync, outbound web access, or a general shell tool.
- A visual workflow editor or user-authored step graphs.
- Full Settings polish, light theme, command palette (Phase 7).

## 5. Anti-goals

- A task that reports `COMPLETED` without a persisted result and step trail.
- Silent filesystem writes, artifact deletion without a preview, or writes outside the task sandbox.
- A second source of truth for queue state (e.g. relying on an in-memory map for recovery).
- Duplicate execution caused by a retry after a lost heartbeat.
- Hiding failures behind a generic “something went wrong”; errors must be specific and inspectable.

---

## 6. Constraints and decisions already made

- The user chose **pg-boss now** over extending the existing DB-lease queue.
- Ollama is the only inference provider; native tool calling only.
- Memory files under `~/Desktop/Fuse-Memory/` remain canonical; DB indexes are derived.
- All external input is validated with Zod; TypeScript strict.
- The worker executes work; the web process only validates, persists, enqueues and streams.
- Never touch Brain-Bash containers; the Compose project stays `fuse`.
- Do not edit already-applied Prisma migrations; add new ones.
- pg-boss 12.41.0 requires Node ≥ 22.12 (satisfied) and is ESM (the repo is `"type": "module"`).

---

## 7. Approach

### 7.1 Options considered

**A. Extend the DB-lease queue (rejected).** Add `Task` rows and reuse the `AgentRun` polling/lease pattern. Lowest risk and no dependency, but it leaves the system owning retry, backoff, expiration and dead-letter logic, and diverges from the design spec’s queue section. The user explicitly chose pg-boss.

**B. pg-boss only for tasks, keep the run poller (rejected).** Smaller change, but the worker would run two unrelated delivery mechanisms, two recovery models and two retry policies. Agent runs are background work too; splitting them makes the system harder to reason about and to harden in Phase 8.

**C. pg-boss for all background work, database remains source of truth (chosen).** pg-boss delivers `agent-run` and `task-execute` jobs, with retries, exponential backoff, expiration, heartbeats and dead-letter queues. Every job payload is just `{ runId }` or `{ taskId }`. Handlers atomically claim the row, so a duplicate delivery is a no-op. The existing polling loop is removed; startup reconciliation re-sends queued rows that have no live job.

### 7.2 Why C

- Matches the spec’s job-queue section and the user’s decision.
- One recovery model: pg-boss’s job heartbeat/expiration plus idempotent DB claims.
- Keeps the UI’s `AgentRun`/`Task` statuses authoritative; pg-boss internals never leak into the UI.
- Testable: queue configuration and handlers are plain functions; integration tests can drive real pg-boss against `fuse_test`.

### 7.3 New modules

| Module | Responsibility | Depends on |
| --- | --- | --- |
| `@fuse/queue` | pg-boss lifecycle, queue names/policies, enqueue helpers, payload schemas | `config`, `contracts`, `observability`, `pg-boss` |
| `@fuse/artifacts` | Path policy, atomic writes, SHA-256, artifact records, retention planning/cleanup | `config`, `database`, `observability` |
| `@fuse/tasks` | Task state machine, planner, step executor, checkpoints, logs, approvals | `agent`, `artifacts`, `database`, `config`, `contracts`, `ollama` |

`@fuse/agent` gains two small extension points (see §9.5) so task-specific tools can be injected without a dependency cycle. The worker becomes the composition root.

---

## 8. Data model

All new tables live in the `public` schema and are created by one Prisma migration, `20261208..._durable_tasks`.

```prisma
enum TaskStatus {
  PENDING
  RUNNING
  PAUSED
  COMPLETED
  FAILED
  CANCELLED
}

enum TaskStepStatus {
  PENDING
  RUNNING
  WAITING_APPROVAL
  COMPLETED
  FAILED
  SKIPPED
}

enum ApprovalKind {
  ARTIFACT_WRITE
}

enum ApprovalStatus {
  PENDING
  APPROVED
  REJECTED
  EXPIRED
}
```

### 8.1 `Task`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `title` | `String` | Derived from instruction if absent, max 120 |
| `instruction` | `String @db.Text` | User goal |
| `status` | `TaskStatus @default(PENDING)` | |
| `plan` | `Json?` | `{ goal, steps: [{ title, instruction }] }` |
| `result` | `String? @db.Text` | Final answer / summary |
| `error` | `String?` | Last bounded error |
| `priority` | `Int @default(0)` | Higher runs first; passed to pg-boss `send` as `priority` |
| `attempt` | `Int @default(0)` | Incremented on each claim |
| `maxAttempts` | `Int @default(3)` | Soft display bound |
| `conversationId` | `String?` | Origin conversation |
| `sourceMessageId` | `String?` | Message that spawned it |
| `idempotencyKey` | `String? @unique` | Client retry safety |
| `pauseRequested` | `Boolean @default(false)` | |
| `cancelRequested` | `Boolean @default(false)` | |
| `workerId` | `String?` | |
| `claimGeneration` | `Int @default(0)` | Fencing token; incremented on every successful claim |
| `logSequence` | `Int @default(0)` | Atomic cursor for `TaskLog` |
| `checkpointSequence` | `Int @default(0)` | Atomic cursor for `TaskCheckpoint` |
| `startedAt` / `heartbeatAt` / `completedAt` | `DateTime?` | |
| `createdAt` / `updatedAt` | `DateTime` | |

Indexes: `[status, priority, createdAt]`, `[conversationId, createdAt]`, `[heartbeatAt]`.

Relations: `conversation?`, `sourceMessage?`, `steps[]`, `checkpoints[]`, `logs[]`, `artifacts[]`, `approvals[]`, `toolExecutions[]`, `conversationLinks[]`.

### 8.2 `TaskStep`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `taskId` | `String` | Cascade delete |
| `ordinal` | `Int` | 1-based |
| `title` | `String` | Short label |
| `instruction` | `String @db.Text` | What this step must do |
| `status` | `TaskStepStatus @default(PENDING)` | |
| `output` | `String? @db.Text` | Completed result |
| `error` | `String?` | |
| `startedAt` / `completedAt` | `DateTime?` | |
| `createdAt` / `updatedAt` | `DateTime` | |

`@@unique([taskId, ordinal])`.

### 8.3 `TaskCheckpoint`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `taskId` | `String` | Cascade delete |
| `sequence` | `Int` | Monotonic per task |
| `stepId` | `String?` | Optional step reference |
| `state` | `Json` | `{ completedStepIds, cursorOrdinal, lastOutput }` |
| `createdAt` | `DateTime @default(now())` | |

`@@unique([taskId, sequence])`.

Checkpoints are written after each step transition and before acknowledging pause/cancel. The step statuses are canonical; the checkpoint is a compact resume marker and audit record.

Both `Task.logSequence` and `Task.checkpointSequence` are allocated with an atomic Prisma `increment` (or `UPDATE ... RETURNING`) inside the same transaction as the insert. Gaps are acceptable if a write fails; duplicate `(taskId, sequence)` values are not, and concurrent worker/API writers cannot race.

### 8.4 `TaskLog`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `taskId` | `String` | Cascade delete |
| `sequence` | `Int` | Monotonic per task, for cursor replay |
| `stepId` | `String?` | |
| `level` | `String` | `info`, `warn`, `error` |
| `type` | `String` | `task.started`, `task.step.started`, `tool.result`, `approval.required`, etc. |
| `message` | `String @db.Text` | Human-readable |
| `data` | `Json?` | Structured detail |
| `createdAt` | `DateTime @default(now())` | |

`@@unique([taskId, sequence])`, `@@index([taskId, createdAt])`.

Streaming deltas are **not** persisted as logs; step output is saved at completion. Logs capture transitions, tool summaries and errors. This keeps the table bounded and still gives an inspectable trail.

### 8.5 `ConversationTaskLink`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `conversationId` | `String` | Cascade delete |
| `taskId` | `String` | Cascade delete |
| `messageId` | `String?` | Optional source message |
| `relation` | `String @default("ORIGIN")` | `ORIGIN` now; future links |
| `createdAt` | `DateTime @default(now())` | |

`@@unique([conversationId, taskId])`.

### 8.6 `Artifact`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `taskId` | `String` | Cascade delete |
| `relativePath` | `String` | Relative to the task directory |
| `mimeType` | `String @default("text/plain")` | |
| `size` | `Int` | Bytes |
| `sha256` | `String` | Hex digest |
| `createdBy` | `String @default("agent")` | `agent` or `user` |
| `createdAt` / `updatedAt` | `DateTime` | |
| `expiresAt` | `DateTime?` | Retention timestamp |
| `deletedAt` | `DateTime?` | Soft-deleted record |

`@@unique([taskId, relativePath])`, `@@index([taskId, createdAt])`, `@@index([expiresAt])`.

### 8.7 `Approval`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `kind` | `ApprovalKind` | |
| `status` | `ApprovalStatus @default(PENDING)` | |
| `taskId` | `String?` | |
| `stepId` | `String?` | |
| `runId` | `String?` | Reserved for run-level approvals |
| `payload` | `Json` | e.g. `{ scope: "task-workspace", directory: "<taskId>", requestedPaths: [...] }` |
| `reason` | `String?` | |
| `decidedBy` | `String?` | `user` |
| `decidedAt` / `expiresAt` | `DateTime?` | |
| `renewedFromId` | `String?` | Links a re-request to the expired approval |
| `createdAt` | `DateTime @default(now())` | |

Indexes: `[status, createdAt]`, `[taskId, createdAt]`.

### 8.8 `ToolExecution`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | |
| `taskId` | `String?` | |
| `runId` | `String?` | |
| `toolName` | `String` | |
| `idempotencyKey` | `String @unique` | e.g. `task:<id>:artifact:<path>:<sha>` |
| `input` | `Json` | |
| `output` | `Json?` | |
| `status` | `String` | `RUNNING`, `COMPLETED`, `FAILED` |
| `error` | `String?` | |
| `startedAt` / `completedAt` | `DateTime?` | |

Used first for artifact writes; available for later side-effecting tools.

### 8.9 `AgentRun` changes

- Keep all existing columns and statuses.
- Add `claimGeneration Int @default(0)` as the fencing token, incremented on every successful claim (§9.10).
- `attempt` continues to be incremented at claim for display.
- `availableAt` becomes vestigial (pg-boss owns retry timing); keep it to avoid a destructive migration and stop reading it for scheduling.
- Add `@@index([status, createdAt])` already exists; no change needed.
- Optionally add `pgBossJobId String?` for diagnostics. Recommended, nullable, no UI dependency.

---

## 9. Execution engine

### 9.1 Enqueue

- Web creates the `Task` row and its origin `ConversationTaskLink` in one transaction, then enqueues `task-execute` with `{ taskId }`.
- The queue is `short` policy with `singletonKey: taskId`, so a duplicate send while a job is already `created` resolves `null` instead of creating a second job.
- `priority` is passed to pg-boss `send`; pg-boss fetches jobs in priority order, so the create form’s priority is enforced, not advisory.
- Enqueue is best-effort with a clear failure path: if `send` throws, the task stays `PENDING`, the API returns `503`, and the worker’s reconciliation pass re-enqueues it later. If the transaction fails, nothing is enqueued.
- `POST /tasks` accepts an optional `idempotencyKey`; a duplicate returns the existing task with `200` instead of creating another.

### 9.2 Claim

The `task-execute` handler receives `[job]`:

1. Load the task.
2. If terminal, ack.
3. Atomically claim:
   ```ts
   updateMany({
     where: {
       id: taskId,
       OR: [
         { status: "PENDING" },
         { status: "RUNNING", heartbeatAt: { lt: new Date(Date.now() - STALE_TASK_MS) } }
       ]
     },
     data: { status: "RUNNING", workerId, startedAt, heartbeatAt, attempt: { increment: 1 }, claimGeneration: { increment: 1 } }
   })
   ```
   If `count === 0`, ack (another worker owns it, or it is paused/terminal). Read back the new `claimGeneration`; it is the fencing token for every write in this attempt (§9.10).
   `STALE_TASK_MS = 30_000`: the DB heartbeat updates every 5s, while pg-boss takes at least ~45s to detect a dead worker and redeliver (30s heartbeat + up to 60s monitor, then the retry delay). So a crashed row is stale by redelivery, and a healthy row is not. This branch is **only** for crash recovery; the normal retry path resets the row to `PENDING` before throwing (see §9.4).
4. Start a heartbeat interval that updates `Task.heartbeatAt` (the queue-level pg-boss heartbeat detects a dead worker; the DB heartbeat lets a new worker take over and drives the UI).
5. Watch two abort sources separately:
   - `job.signal` from pg-boss means the claim was lost (expired or taken over). Stop immediately and return without writing status, step results or “started” logs; the new owner continues.
   - `cancelRequested` in the database means the user cancelled. Abort the in-flight provider call and finalize the task as `CANCELLED` (see §9.6).

### 9.3 Plan

If `Task.plan` is null:

1. Call the FAST role, falling back to PRIMARY, with a JSON-format prompt: goal + 1–7 steps, each `{ title, instruction }`.
2. Validate with Zod. On any failure, fall back to a single step whose instruction is the task instruction.
3. Persist `Task.plan` and `TaskStep` rows (`PENDING`) in one transaction.
4. Log and emit `task.plan.created`.

A one-step task is the normal case for simple requests and skips the “plan” feel in the UI.

### 9.4 Step loop

For each step in ordinal order:

1. If `cancelRequested`: mark remaining steps `SKIPPED`, task `CANCELLED`, checkpoint, ack.
2. If `pauseRequested`: mark task `PAUSED`, clear `pauseRequested`, checkpoint, log, ack. Pause takes effect **between steps**, as specified.
3. Skip steps already `COMPLETED`.
4. Reset a `RUNNING` or `WAITING_APPROVAL` step to `PENDING` on resume (a crashed step had no committed output).
5. Mark step `RUNNING`, log `task.step.started`, emit.
6. Build the step prompt:
   - Task goal and step instruction.
   - Outputs of prior completed steps, truncated to a bounded budget.
   - Conversation history frozen at creation: the visible branch up to `sourceMessageId` (set to the latest visible message when the task is created), not whatever the user typed later. No conversation means no history.
   - Core memory and memory retrieval happen inside `runAgentTurn`.
7. Call `runAgentTurn` with:
   - `runId: step.id` (memory retrieval log and audit only; no FK).
   - `conversationId: task.conversationId ?? "task"`.
   - `toolsEnabled` only if the primary model reports `tools`.
   - `extraTools` from `@fuse/tasks`: `write_artifact` when tools are enabled.
   - `signal`: aborted by job signal or cancellation poll.
   - `onEvent`: maps `tool.started`, `tool.result`, `citation` and `retrieval.unavailable` to `TaskLog` rows with the step id. `message.delta` is ignored for persistence.
8. On success: save `step.output`, mark `COMPLETED`, write a checkpoint, log, emit, update `Task.heartbeatAt`.
   - **Artifact success criterion:** if the last `write_artifact` attempt in the step failed, fail the step with that tool error instead of recording `COMPLETED`. A later successful `write_artifact` in the same step clears the failure. A full result verifier is deferred to Phase 8.
9. On `AgentToolInterrupt` (approval required): mark step `WAITING_APPROVAL`, task `PAUSED`, write a checkpoint, log, ack. Do **not** fail the task.
10. On abort caused by user cancellation: mark step `PENDING` (so a future retry can run it), task `CANCELLED`, checkpoint, ack.
11. On any other error: mark step `FAILED`, set task `error`, set task status back to `PENDING` (clear `workerId`/`heartbeatAt`), log, and throw so pg-boss retries with backoff. Resetting to `PENDING` is required: the next delivery must be able to claim the row.
12. If `job.signal` aborts because the claim was lost, stop immediately and return without writing status, step results or ownership logs; the new owner continues.

After all steps: set `result` to the last non-empty step output (or a concatenation if useful), status `COMPLETED`, `completedAt`, write a final checkpoint, log, and ack.

### 9.5 Agent runtime extension points

The runtime gains these extension points:

1. **`AgentTool` export** — the existing internal `RegisteredTool` shape becomes an exported `AgentTool` type (definition, Zod schema, handler).
2. **`extraTools?: AgentTool[]` on `AgentTurnInput`** — appended to the built-in registry when tools are enabled. The handler context gains `metadata?: Record<string, unknown>` so a task tool can receive `{ taskId, stepId }`.
3. **`AgentToolInterrupt`** — an error class with `kind: "approval"`, `approvalId`, `message`. `executeTool` rethrows it instead of converting it into a tool result, so the task engine can pause rather than letting the model continue.
4. **`AgentTurnResult.toolResults`** — `Array<{ name, status, summary }>` so the task engine can detect a failed `write_artifact` and apply the success criterion in §9.4.
5. **Tool filtering** — `AgentTurnInput` gains `excludeTools?: string[]` (or an equivalent registry filter). Task steps exclude `propose_memory`, because tasks are memory-neutral in Phase 3.

Tasks may read and search memory, but they do not propose memory changes and do not trigger conversation summaries or memory proposals. This keeps task transcripts out of the review queue; consolidation belongs to Phase 4.

These changes do not alter existing chat behavior: with no `extraTools`, no `excludeTools` and no interrupt, the runtime is unchanged.

### 9.6 Pause, resume, cancel, retry

| Action | Guard | Effect |
| --- | --- | --- |
| Pause | `PENDING`, `RUNNING`, `WAITING_APPROVAL` | Set `pauseRequested`; if `PENDING`, set `PAUSED`; if `RUNNING`, the engine pauses at the next step boundary; log |
| Resume | `PAUSED` | Clear `pauseRequested`; step `WAITING_APPROVAL` stays paused until its approval is decided; otherwise set `PENDING` and enqueue |
| Cancel | `PENDING`, `RUNNING`, `PAUSED`, `WAITING_APPROVAL` | Set `cancelRequested`; if not running, set `CANCELLED` immediately; if running, abort the signal and let the handler finalize; log |
| Retry | `FAILED`, `CANCELLED` | Reset `FAILED`, `RUNNING`, `WAITING_APPROVAL` and `SKIPPED` steps to `PENDING`; keep `COMPLETED`; clear error/result; status `PENDING`; enqueue |

All actions use conditional `updateMany` so a stale UI cannot drive an invalid transition. Invalid transitions return `409` with the current status.

### 9.7 Recovery

- **Worker crash:** pg-boss stops receiving heartbeats; after `heartbeatSeconds` + up to one monitor interval, it retries the job (or dead-letters it). The retried handler sees `RUNNING` with a stale `heartbeatAt`, claims it, resets the interrupted step to `PENDING`, and skips completed steps. The retryable-error path also sets the row to `PENDING` before throwing, so a fast redelivery can claim it even before the stale threshold.
- **Queued row with no job** (e.g. `send` failed after commit): a reconciliation pass on worker start and every 60s selects `PENDING` tasks and `QUEUED` agent runs older than 30s and re-sends them. `singletonKey` + the DB claim make this safe.
- **Duplicate delivery** (expired job still running): the DB claim guard and fresh `heartbeatAt` cause the duplicate to ack; pg-boss aborts the old handler via `job.signal`.
- **Terminal failure:** the `task-execute-dlq` / `agent-run-dlq` handler marks the row `FAILED` with a bounded error and `completedAt`. The UI offers Retry.

### 9.8 Idempotency

- Task creation: optional unique `idempotencyKey`.
- Enqueue: `short` queue + `singletonKey`.
- Claim: conditional `updateMany`.
- Step completion: conditional update on `status = RUNNING` and matching `workerId`/attempt; a late writer cannot overwrite a newer attempt.
- Artifact writes: `ToolExecution.idempotencyKey` unique; a completed key returns the prior artifact instead of rewriting.
- Memory proposals: already deduplicated by the existing proposal rules.

---

### 9.9 Tool capability gate

`POST /tasks` inspects the PRIMARY model before creating anything:

- No enabled PRIMARY model, or Ollama unreachable → `409` with a Setup link.
- PRIMARY does not report the `tools` capability → `422` with `{ code: "MODEL_LACKS_TOOLS", message: "Assign a tool-capable primary model in Setup before creating tasks." }`.

The Task Center disables the create form with the same explanation. Chat remains available with non-tool models. This prevents a task that was asked to produce a file from “completing” with only prose and no artifact. The check is a capability read, not a new model-role rule: any tool-capable Ollama model works.

### 9.10 Fencing and side-effect safety

**Claim generation.** Every successful claim increments `Task.claimGeneration` (and `AgentRun.claimGeneration`). The handler holds that number for its lifetime. It is the fencing token: a worker whose generation is no longer current must not write anything — not a status, step, checkpoint, log, audit event, proposal or artifact record.

**Write helper.** All handler writes go through `withClaim(taskId, generation, fn)`, which opens a transaction, locks/reads the task row, verifies `claimGeneration === generation` (and `workerId` matches), and only then runs `fn`. Inserts into `TaskLog`/`TaskCheckpoint` and updates to `Task`/`TaskStep` use the same transaction so a stale generation cannot interleave. The API’s user actions are not fenced: they read the current generation under the same lock and are legitimate owners.

**Lost claim.** `job.signal` aborts when pg-boss has already failed/expired the job or another worker took it. The handler stops immediately: no status write, no step result, no log, no checkpoint, no artifact record. Fencing is the backstop if a signal is late; even a handler that keeps running cannot commit a stale write.

**Filesystem side effects.** A file write cannot join a database transaction, so it is made idempotent and fenced as closely as possible:

1. Re-check the claim immediately before the write; if stale, do not write.
2. Write atomically: temp file in the task sandbox, then `rename`.
3. Content-addressed identity: `ToolExecution.idempotencyKey = task:<taskId>:artifact:<path>:<sha256>`. A repeat write with the same bytes is a no-op; a different payload replaces the file atomically.
4. Record the `Artifact` row only inside `withClaim`. If the worker loses the claim between write and record, the record is rejected; the file may remain as an orphan. The next attempt rewrites the same content and records it. Orphans are never silently deleted; a task-detail reconciliation reports untracked files for review.

**Crash after success, before checkpoint.** Step progress is checkpointed after the step returns. If the worker dies after an operation but before the step output/checkpoint commits, the step is re-run from `PENDING`. Phase 3 task operations are safe to repeat:

- Reads/search are naturally idempotent.
- Artifact writes use the content-addressed key above.
- Memory proposals are disabled for tasks.
- No task tool performs an external side effect.

**Non-idempotent operations.** Any future tool that cannot be repeated must declare that in its definition. The executor will not auto-retry a step whose transcript shows an executed non-idempotent tool; it marks the task `FAILED` with a “manual review required” error and preserves the step output and tool records. Phase 3 implements no such tool, but the rule is part of the engine so later phases cannot silently introduce duplicated work.

**Dead-letter handling.** The DLQ handler marks a task `FAILED` only when it is still `PENDING`/`RUNNING` with a stale heartbeat (no newer claim). A live newer worker with a fresh heartbeat wins; the DLQ job is acknowledged without overwriting it.

## 10. pg-boss configuration

### 10.1 Queues

| Queue | Policy | Retry | Backoff | Expire | Heartbeat | Dead letter |
| --- | --- | --- | --- | --- | --- | --- |
| `agent-run` | `short` | 2 | 10s, exponential, max 120s | 1800s | 30s | `agent-run-dlq` |
| `task-execute` | `short` | 3 | 15s, exponential, max 300s | 3600s | 30s | `task-execute-dlq` |
| `agent-run-dlq` | `standard` | 0 | — | 900s | — | — |
| `task-execute-dlq` | `standard` | 0 | — | 900s | — | — |

`notify: true` on the two work queues, with `useListenNotify: true` on the web instance so a new job wakes its worker quickly. The worker’s polling fallback remains.

### 10.2 Lifecycle

- **Worker:** `new PgBoss({ connectionString: DATABASE_URL, schema: "pgboss", application_name: "fuse-worker", max: 5, useListenNotify: true })`; `start()` installs/migrates the `pgboss` schema (`migrate: true`), `supervise: true`, `schedule: true`. Create the four queues, register workers, start reconciliation + `WorkerHeartbeat`.
- **Web:** lazy singleton, `new PgBoss({ connectionString, schema: "pgboss", application_name: "fuse-web", max: 3, supervise: false, schedule: false })`. Start on first enqueue, create the queues. A `globalThis` guard prevents duplicate pools during Next.js dev reloads.
- **Shutdown:** on `SIGINT`/`SIGTERM`, stop accepting work, `boss.stop({ wait: true, graceful: true })` with a bounded timeout, disconnect Prisma, log.
- **Schema ownership:** pg-boss owns the `pgboss` schema and its own migration table. Prisma owns `public`. This is documented in the README/phase report; `prisma migrate status` remains about public tables only.
- **Next.js:** add `serverExternalPackages: ["pg-boss"]` (or the Next 15 equivalent) if bundling causes issues; verify during implementation.

### 10.3 Agent-run migration

- Remove the 1s poll loop from `apps/worker/src/index.ts`.
- Keep `claimRun` as an exported handler and wrap it in a `work("agent-run", ...)` callback.
- Add an atomic claim at the top of `claimRun`: `updateMany({ where: { id, status: "QUEUED" }, data: { status: "RUNNING", ... } })`; ack if `count === 0`. On a retryable error, reset the run to `QUEUED` (clear `workerId`/`heartbeatAt`) before throwing. On `job.signal` because the claim was lost, stop without writing.
- Keep the DB heartbeat interval during a run (for UI and takeover), even though pg-boss also heartbeats the job.
- Keep stale-run requeue as a **reconciliation** concern only: rows `RUNNING` with a stale heartbeat are left for pg-boss retry; if no job exists, the reconciler re-sends. Remove the old `attempt >= MAX_RUN_ATTEMPTS` failure path; terminal failure now comes from the dead-letter handler.
- `POST /conversations/:id/messages` (and regenerate) enqueue `agent-run` after the transaction commits.

---

## 11. Artifacts and approvals

### 11.1 Workspace contract

- Root: `FUSE_WORKSPACE_DIR` (default `~/Desktop/Fuse-Workspace`), recorded by Setup as an `ApprovedRoot` with mode `ARTIFACT_WRITE`. If no matching approved root exists, `write_artifact` fails with “The artifact workspace is not set up.” rather than writing anywhere else.
- Task sandbox: `<workspace>/<taskId>/`.
- The sandbox directory is created on first write with mode `0o700`.
- Path policy: use `resolveInsideRoot(taskRoot, relativePath)`, which rejects absolute paths, NUL bytes, `..` escapes and symlink escapes. Additionally reject Windows drive prefixes and any path whose resolved form is not under the task root.
- Max single artifact: 1 MiB of UTF-8 text. Larger output must be split by the agent or summarized.

### 11.2 `write_artifact` tool

Input: `{ path: string, content: string, mimeType?: string }`.

Flow:

1. Validate path and size.
2. Ensure an `ARTIFACT_WRITE` approval exists for this task:
   - Look for `Approval` with `kind=ARTIFACT_WRITE`, `taskId`, `status=APPROVED`, and a payload scope covering the task workspace **and a valid grant** (`expiresAt` is null or later than now). An expired `APPROVED` row is never reused.
   - If none, create (or reuse an existing `PENDING`) approval with `{ scope: "task-workspace", directory: "<taskId>", requestedPaths: [path] }`, set `renewedFromId` to an expired approval when one exists, log `approval.required`, and throw `AgentToolInterrupt`.
3. With approval, compute SHA-256, write atomically (temp file + `rename`), record/update `Artifact`, and record `ToolExecution` with idempotency key `task:<taskId>:artifact:<path>:<sha>`.
4. Return `{ path, size, sha256 }` and log `artifact.written`.

Approval API:

- `GET /api/v1/approvals?status=PENDING`
- `POST /api/v1/approvals/:id/approve` → `APPROVED`, `decidedBy: "user"`, `decidedAt`, and a fresh grant window `expiresAt = now + FUSE_APPROVAL_TTL_HOURS`; if the linked task is `PAUSED` with a `WAITING_APPROVAL` step, set it `PENDING`, set the task `PENDING`, enqueue.
- `POST /api/v1/approvals/:id/reject` → `REJECTED`; linked task → `FAILED` with “Artifact write was rejected.”; step → `FAILED`.
- Expiry: approvals are created with `expiresAt = now + FUSE_APPROVAL_TTL_HOURS` (default 24, validated by Zod), and approval sets a fresh grant window. A worker maintenance pass marks pending approvals past `expiresAt` as `EXPIRED`, marks the linked step `FAILED`, sets the task `FAILED` with “Artifact approval expired.” and logs it. Retry is then available normally; no task is stranded in `PAUSED`.
- **Renewal on retry:** an `APPROVED` grant past `expiresAt` is invalid at the next protected operation. Retry never reactivates or reuses it; the write tool creates a new `PENDING` approval (`renewedFromId` points at the expired row), the task pauses at `WAITING_APPROVAL`, and the user must approve again. The protected write only proceeds on a valid `APPROVED` grant.

### 11.3 Retention

- `FUSE_ARTIFACT_RETENTION_DAYS` (default 30, `0` = keep forever). New env var, validated by Zod.
- On write: `expiresAt = createdAt + retentionDays`.
- `planArtifactCleanup()` returns expired, not-yet-deleted artifacts with path, size and total bytes.
- `DELETE /api/v1/artifacts/retention` requires `{ confirm: true }`; it deletes files only inside each task sandbox, marks rows `deletedAt`, and records a `TaskLog`/`AuditEvent`. The UI shows the preview first; cleanup is never silent.
- A `scripts/artifact-retention.ts` CLI supports `--dry-run` (default) and `--confirm` for cron/manual use.

### 11.4 Security

- All mutations require the existing same-origin guard.
- Tool output is treated as untrusted; the runtime already truncates and the model is told files are data, not instructions.
- Approval payloads are validated with Zod; no client-supplied filesystem paths are trusted.
- Artifact downloads resolve through the same path policy and set `Content-Disposition: attachment`.
- Audit events: `artifact_written`, `artifact_cleanup`, `task_action`, `approval_decided`.

---

## 12. API surface

All under `/api/v1`, JSON, `{ error: { code, message } }` on failure.

### Tasks

- `GET /tasks?status=&conversationId=&cursor=&limit=` — summaries, newest first.
- `POST /tasks` — `{ title?, instruction, conversationId?, sourceMessageId?, priority?, idempotencyKey? }` → `202 { task }`. Returns `409` when no enabled PRIMARY model exists and `422` when it lacks tools (§9.9). When `sourceMessageId` is omitted but `conversationId` is present, the latest visible message becomes the frozen source.
- `GET /tasks/:id` — task + steps + checkpoints + recent logs + artifacts + pending approvals.
- `GET /tasks/:id/steps`
- `GET /tasks/:id/logs?after=<sequence>`
- `GET /tasks/:id/checkpoints`
- `GET /tasks/:id/events` — SSE replay from `TaskLog.sequence`, live while `PENDING|RUNNING|PAUSED`, terminal snapshot then close (same shape as run events).
- `POST /tasks/:id/pause|resume|cancel|retry` → `{ task }` or `409`.
- `GET /tasks/:id/artifacts`
- `GET /tasks/:id/artifacts/:artifactId/download`

### Approvals

- `GET /approvals?status=PENDING`
- `POST /approvals/:id/approve|reject`

### Retention

- `GET /artifacts/retention` — preview `{ count, bytes, items[] }`.
- `DELETE /artifacts/retention` — `{ confirm: true }`.

### Contracts

New `packages/contracts/src/tasks.ts` with Zod schemas for create input, actions, status filters, task/step/log/artifact/approval output, retention preview and queue payloads. `@fuse/queue` and the API both import these; the worker re-validates job payloads before touching the database.

---

## 13. UI

### 13.1 Task Center (`/tasks`)

- **Lanes / filters:** Pending, Running, Paused, Completed, Failed, Cancelled. A compact list with title, status pill, age, linked conversation and progress (`2 / 5 steps`).
- **New task:** instruction textarea, optional title, priority, “Create”.
- **Detail:** header with status and actions; plan/steps with status; expandable step output; checkpoints timeline; logs (cursor/refresh); artifacts with size/checksum/download; approvals card with Approve/Reject; error banner with Retry.
- **Live:** while active, poll `GET /tasks/:id` every 2s or use the SSE endpoint; stop polling on terminal status.
- **Empty states:** “No tasks yet — create one from a conversation or here.”

### 13.2 Chat integration

- Each user/assistant message gets a “Create task from this” action (or a composer toggle “Run as task”).
- The Task page links back to the conversation; the chat shows a small task card with status and a link.
- A task created from a message stores `conversationId` + `sourceMessageId` and creates the `ConversationTaskLink`.

### 13.3 Approvals

- Pending approvals appear in the task detail and in a global “Approvals” section of the Task Center.
- Approving resumes the task; rejecting fails it with a clear reason.

### 13.4 Retention

- Task Center “Artifacts” panel shows a “Clean up expired” action with a preview dialog (count, bytes, sample paths) and an explicit confirm.

Navigation: add “Tasks” to the shell. Use the existing design tokens and components; no new UI framework.

---

## 14. Error handling and observability

- User-visible errors are specific: “Assign a tool-capable primary model in Setup before creating tasks.”, “Artifact write rejected.”, “The worker stopped before this step completed; retrying.”
- Every status transition logs via `@fuse/observability` with `taskId`, `stepId`, `attempt`, `workerId`.
- `TaskLog` is the product-facing trail; structured logger is the operator trail.
- Metrics-by-logs: queue depth, retry counts, task duration, approval wait time via log fields (no metrics backend in Phase 3).
- Audit events for task actions, approvals and artifact writes/cleanup.

---

## 15. Testing

### Unit

- Task state machine: every action from every status; invalid transitions rejected.
- Planner: valid JSON, malformed JSON fallback, step cap.
- Checkpoint/resume: completed steps skipped, `RUNNING` reset, cancellation between steps.
- Retry: failed step reset, completed steps preserved.
- Artifact path policy: absolute, `..`, NUL, symlink escape, oversized content, valid nested paths.
- Atomic write + SHA-256 + idempotent rewrite.
- Approval gate: interrupt propagation, approve resumes, reject fails, expiry.
- Retention planning and safe deletion.
- Queue payload schemas and queue option mapping.
- Agent runtime: `extraTools` are exposed only when tools are enabled; `AgentToolInterrupt` propagates.

### Integration (`fuse_test`)

- New Prisma migration applies cleanly.
- Start pg-boss in the test database, create queues, enqueue a task with a fake model handler, run the worker handler, assert step/checkpoint/status/log rows.
- Restart simulation: abort mid-step, re-deliver, assert the completed step is not repeated and the interrupted step re-runs.
- Pause at a step boundary and resume.
- Artifact write without approval pauses; approve resumes; file exists with matching checksum.
- API validation and same-origin denial.
- Dead-letter handler marks the row `FAILED`.
- Clean up pg-boss jobs/schema between tests; never touch the development database.

### Regression cases from the design review

- A retryable step error sets the task back to `PENDING`; the next delivery claims and continues it. A lost claim (`job.signal`) writes nothing.
- A stale `claimGeneration` cannot write status, steps, logs, checkpoints, audit events or artifact records.
- A crash after an artifact write but before its checkpoint/record is recovered by re-running the step; the bytes are identical and there is no duplicate artifact row.
- An expired `APPROVED` grant is never reused; retry creates a new `PENDING` approval (`renewedFromId`) and pauses the task again.
- A DLQ job does not mark a task failed while a newer worker has a fresh heartbeat.
- Retry after cancel resets `SKIPPED` steps and re-runs them; it never jumps to `COMPLETED`.
- Approval expiry marks the task `FAILED` and Retry works.
- A non-tool PRIMARY returns `422` from `POST /tasks`.
- A failed `write_artifact` with no later success fails the step.
- Concurrent `TaskLog` writers produce unique sequences.
- `priority` reaches pg-boss `send`.
- A task created mid-conversation uses history only up to its source message.
- Task steps create no `MemoryProposal` and no `ConversationSummary`.

### Live smoke (manual, recorded in the phase report)

1. Assign a temporary primary role (tools-capable model, e.g. `gpt-oss:20b`).
2. Create a 2-step task from chat: “Create a file pong.txt containing pong, then confirm it exists.”
3. Verify `RUNNING` → approval → `PAUSED` → approve → `COMPLETED`, artifact checksum, step logs.
4. Create another task, wait for step 1, `SIGKILL` the worker, restart it, verify resume from step 2 (step 1 not repeated).
5. Pause/resume and cancel a third task.
6. Remove the temporary role and test rows.

---

## 16. Rollout and compatibility

1. Add the migration; apply to `fuse` and `fuse_test`.
2. Add `pg-boss@12.41.0` as a dependency of `@fuse/queue`; pnpm lockfile update.
3. Add `FUSE_ARTIFACT_RETENTION_DAYS` (default 30) and `FUSE_APPROVAL_TTL_HOURS` (default 24) to `EnvSchema`, `.env.example` and the init-env script.
4. Implement `@fuse/queue`, `@fuse/artifacts`, `@fuse/tasks`, runtime extensions.
5. Migrate agent runs to pg-boss and remove the polling loop in the same change (no dual delivery).
6. Add API routes, contracts and UI.
7. Run typecheck, unit, integration, build.
8. Live smoke; write `docs/phase-reports/phase-3.md`; update the Phase 3 plan.
9. Commit in logical checkpoints; keep `main` green.

Rollback: the feature is additive until the worker is switched to pg-boss. If pg-boss proves unstable, the previous worker process can be restored from the last commit; new tables remain harmless. After the switch, rolling back requires draining pg-boss jobs first (documented in the phase report).

---

## 17. What is left to the builder

- Exact pg-boss handler/DLQ output fields (verify against 12.41.0 while implementing).
- Exact Next.js server-external configuration for `pg-boss`.
- Visual layout of the Task Center within the existing design tokens.
- Whether to add a `pgBossJobId` column now or only log it.
- Splitting the migration into one or two files if Prisma’s diff is large.
- The content/composition of the final task result when steps produce multiple outputs.

## 18. Decisions from the design review

- Task creation is blocked when the PRIMARY model lacks tool support (`422`, Setup link); chat remains available for non-tool models. See §9.9.
- Tasks are memory-neutral: they may read/search memory, but they do not expose `propose_memory` and do not trigger conversation summaries or memory proposals.
- Approval TTL defaults to 24 hours; expiry fails the task and makes Retry available.
- Conversation context is frozen at the source message, not read live at execution time.
- A retryable step error resets the task to `PENDING` before throwing, so the next delivery can claim it; a lost claim writes nothing.
- Retry resets `SKIPPED` steps; a cancelled task cannot jump to `COMPLETED`.
- `TaskLog` and `TaskCheckpoint` sequences come from atomic counters on `Task`.
- `priority` is sent to pg-boss, so it affects delivery order.
- **Fencing:** every claim increments `claimGeneration`; a stale generation cannot write status, steps, logs, checkpoints, audit events or artifact records. A lost claim writes nothing.
- **Approval renewal:** an expired approval is never reused; retry requests a fresh approval before the protected write.
- **Repeatable side effects:** artifact writes are content-addressed and idempotent; the recovery behavior for a crash between an operation and its checkpoint is documented in §9.10, and future non-idempotent tools must declare themselves so the executor cannot auto-retry them.

---

## 19. Out of scope (planned later)

- Schedules, reminders, heartbeats, standing instructions, event rules, notifications (Phase 5).
- Skills and MCP (Phase 6).
- Dreaming (Phase 4).
- Multi-step user-authored workflows, branching tasks, task templates.
- Cloud/remote workers, distributed execution beyond one local worker.
- Rich artifact previews (images, PDFs) and code highlighting beyond the existing Markdown renderer.
