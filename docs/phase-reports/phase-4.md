# Phase 4 — Dreaming Report

**Verified:** 2026-12-10  
**Implementation status:** Phase 4 dreaming scope is implemented, reviewed and verified against the isolated `fuse_test` database; the three Phase 4 migrations are also applied to the development `fuse` database (verified 2026-12-10 with `prisma migrate deploy` and `prisma migrate status`).

## Delivered

- Database: `DreamRun` model with `activeKey` (unique while a run is active), `trigger`, `status`, bounded `windowStart`/`windowEnd`, `summary`, `statistics`, `error` and `rollbackManifest`; `dreamRunId` attribution on `MemoryProposal`, `MemoryConflict` and `MemoryVersion`. Additive migrations `20261209093000_memory_dream_runs`, `20261209113000_dream_run_active_key`, `20261209121500_dream_review_attribution` — applied and finished on `fuse_test` only.
- Dream service (`@fuse/memory`): bounded sources (31-day window, 31 daily notes, 20 KB per note, 60 K total chars, 100 messages), zod-strict proposal output (max 20 proposals × 20 KB), allowed-target allowlist that excludes daily history, instructions and backups, verbatim evidence-quote verification before any proposal is stored, duplicate/conflict detection, and persistent run lifecycle (`QUEUED → RUNNING → COMPLETED | FAILED`). No memory contents or secrets are written to logs; `secret` targets are rejected and `secret` daily notes are excluded from model input.
- Inference: the local `MEMORY` role via Ollama with a 180 s consolidation timeout and native tool-calling only; every call can be cancelled through an `AbortSignal`.
- Manual path: `POST /api/v1/memory/dream`, `GET /api/v1/memory/dream` history and `GET /api/v1/memory/dream/[id]` detail (proposals, conflicts, versions, rollback manifest). Manual runs are synchronous and refuse to start while another run is queued or running.
- Review: dreams only create `PENDING` `MemoryProposal` rows; canonical files change only through the existing human review path.
- Guarded rollback: `POST /api/v1/memory/dream/[id]/rollback` restores `UPDATE`s from version snapshots, removes `CREATE`s while keeping a recoverable copy under `backups/rollback/<runId>/`, and reverses `ARCHIVE`s. Hash guards skip files edited after approval; missing snapshots fail that item; repeated rollback of a completed manifest is a no-op. Rollback is refused while proposals are still pending and processes same-target changes newest-first so the pre-run state is restored.
- Scheduling and operations: `memory-dream` and `memory-dream-dlq` queues, a worker handler with atomic claim, duplicate-delivery no-op, failed-run retry reset, stale `RUNNING` re-claim, cancellation and DLQ finalization; a scheduler tick bounded to one active run with a stable active key; reconciliation that fails abandoned runs and re-enqueues missed queued runs. Validated schedule settings (enabled, interval 1–720 h, lookback 1–31 days, recovery batch 1–20) are stored in `AppSetting` under `memory.dream.schedule`.
- Web: origin-protected `GET`/`PUT /api/v1/memory/dream/schedule` (audited), plus Memory Explorer controls for rolling back runs and editing the schedule with latest/active-run status and errors. Manual runs remain available when scheduling is disabled.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 26 files, 114 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 15 files, 91 tests |
| `pnpm build` (web) | Passed; includes the dream, rollback and schedule routes |
| Independent review | Completed; Critical and Important findings fixed (see follow-up) |

## Safeguards in force

- Proposal-only output: original daily history is read-only and never rewritten; a dream run cannot write a canonical memory file.
- Bounded work: window, source size, proposal count and proposal size are capped; output is schema-validated.
- Evidence: every quoted excerpt must appear verbatim in the cited supplied source.
- One active run: the scheduler, manual route and unique active key prevent overlapping runs.
- Recovery: a stopped worker's run is failed by reconciliation, and lost queued jobs are re-sent idempotently.
- Rollback: hash-guarded, review-gated, idempotent, with a persisted manifest and recoverable copies.
- Sensitivity: a proposal can never lower an existing target's sensitivity, and snapshots are excluded from the memory tree and index.

## Limitations

- The three Phase 4 migrations are applied to the development `fuse` database.
- Scheduled windows use UTC boundaries; timezone-aware dreaming is deferred to Phase 5.
- Manual runs execute synchronously in the web process; only scheduled runs use the queue.
- `batchLimit` bounds queued-run recovery per tick, not runs started per tick, because concurrency is limited to one active run.

## Exact commands run

```bash
pnpm typecheck
pnpm test
pnpm test:integration        # with DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"
pnpm build
```

## Phase 4 review follow-up (2026-12-10)

- Raised the dream model timeout from the client default (5 s) to 180 s and threaded cancellation through source loading and the model call.
- Made rollback process same-target changes newest-first, refuse to run while proposals are pending, and retry failed manifests instead of freezing an empty one.
- Replaced the per-worker scheduled active key with a stable key so two workers cannot both create a scheduled run.
- Blocked manual runs while any other run is queued or running.
- Prevented proposals from lowering an existing target's sensitivity.
- Excluded `backups/` snapshots from the memory tree and indexer.
- Added regression coverage for the source-loading/immutability path, cancellation, rollback ordering/manifest guards, schedule dedupe and the manual active-run guard.
- The pending-proposal check now runs before the recorded-manifest no-op, so a repeat rollback also rejects when new proposals became PENDING after a first rollback.
