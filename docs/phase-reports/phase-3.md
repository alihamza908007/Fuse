# Phase 3 — Durable Tasks Report

**Verified:** 2026-12-09  
**Implementation status:** Phase 3 durable tasks scope is implemented, tested and verified end to end with a live smoke run, then cleaned up.

## Delivered

- Database: `Task`, `TaskStep`, `TaskCheckpoint`, `TaskLog`, `ConversationTaskLink`, `Artifact`, `Approval`, `ToolExecution` models plus `AgentRun.claimGeneration` / `Task.claimGeneration`; migrations `20261209090500_drift_cleanup` and `20261209091217_durable_tasks` applied to the `fuse` and `fuse_test` databases.
- Contracts: task/approval/action schemas and types in `@fuse/contracts`.
- Queue: `@fuse/queue` pg-boss client, queues `agent-run`, `task-execute`, `agent-run-dlq`, `task-execute-dlq`, enqueue helpers and policy configuration (dead-letter queues created before their sources).
- Runtime: `runAgentTurn` accepts extra tools, tool results and approval interrupts; `recordAgentRunEvent` fences writes when a claim generation is supplied.
- Artifacts: confined (`FUSE_WORKSPACE_DIR/<taskId>/`), atomic (temp + rename), content-addressed, 1 MiB cap, retention preview/delete.
- Task engine: state machine, atomic claim fencing, logs/checkpoints, pause/resume/cancel/retry, planner, approvals with 24h TTL and renewal, `write_artifact` tool, executor, DLQ failure handling.
- Worker: pg-boss composition root (`apps/worker/src/index.ts`, `run-handler.ts`, `task-handler.ts`, `maintenance.ts`) with heartbeat, cancellation polling, retryable reset to `QUEUED`, DLQ handling and periodic reconciliation.
- Web: task/approval/artifact-retention APIs, task runtime dependency seam, Task Center UI with lanes, create form, actions and live detail; chat integration with a per-conversation “Start task” flow.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 25 files, 100 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 10 files, 51 tests |
| `pnpm build` (web) | Passed; includes `/api/v1/tasks`, approvals and retention routes |
| pg-boss delivery integration | Passed: delivery, idempotent re-send, DLQ move, restart recovery |
| Live smoke (2026-12-09) | Passed with `gpt-oss:20b` (temporarily set as PRIMARY) |

## Live smoke (2026-12-09)

1. Worker started from the new composition root (`pnpm --filter @fuse/worker start`).
2. Task created through the web API: “Create smoke-pong.txt containing exactly pong, then confirm the file exists.”
3. Observed `RUNNING` → planner produced 2 steps → first step executed → task reached `PAUSED` at step 2 with a pending `ARTIFACT_WRITE` approval (`task-workspace` scope, requested path `smoke-pong.txt`).
4. Approval decided via API → task resumed and completed; artifact `smoke-pong.txt` created with the exact content `pong`; recorded SHA-256 matched (`9795c5ff8937f23526ccb207a5684c1fc94a7854e19c021b39d944e51f5baef2`).
5. Worker process was `SIGKILL`ed and restarted; tasks that had reached a terminal state stayed `COMPLETED` and were not re-executed.
6. Cleanup: temporary task rows and artifact files were removed, PRIMARY role restored to `gemma4:26b-mlx`, and the worker/web dev processes were returned to their normal local state.

## Safeguards in force

- Fencing: every claim increments `claimGeneration`; `withClaim` fences approval requests, artifact file writes, and their database records; a stale claim creates no approval or artifact side effects.
- Approvals: 24h TTL (configurable `FUSE_APPROVAL_TTL_HOURS`); an expired approval fails the task and never allows a silent reuse; Retry requires a fresh approval before the protected operation.

## Limitations

- Orphan artifacts: a crash between an idempotent artifact write and the fenced DB record can leave a file without a row.
- Single-worker assumption for the live smoke; queue concurrency is configured via `FUSE_WORKER_CONCURRENCY`.
- Task completion uses the last non-empty step output; multi-output composition is deferred (spec §17).

## Exact commands run

```bash
pnpm typecheck
pnpm test
pnpm test:integration        # with DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"
pnpm build
pnpm tsx scripts/artifact-retention.ts   # dry run
npx vitest run scripts/artifact-retention.test.ts
```

## Phase 3 review follow-up (2026-12-09)

- Corrected the applied migration names above to match the database migration history.
- Fenced approval-request side effects and moved artifact file writes behind the claim-generation check. Stale workers now create neither approval records/logs nor artifact files/records.
- Made concurrent task creation with the same idempotency key recover the winning task instead of returning a unique-constraint error.
- Fixed profile proposals: `identity/owner_profile.md` maps to the canonical `USER.md`, proposal argument guidance requires content for create/update, and schema failures now include field-level messages so the model can recover.
- Regression verification: `pnpm typecheck` passed; `packages/agent/src/runtime.test.ts` passed (8 tests); focused integration suites for artifact writes and task creation passed against `fuse_test` (17 tests).
