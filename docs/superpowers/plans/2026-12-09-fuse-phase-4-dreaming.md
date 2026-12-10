# FUSE Phase 4 — Dreaming Implementation Plan

**Status:** Complete — 2026-12-10. Manual runs, run inspection/controlled review, guarded rollback, and scheduled worker runs are implemented and verified on `fuse_test`; the Phase 4 migrations have not been applied to the development `fuse` database.

**Goal:** Add scheduled and manual memory consolidation that reviews recent activity and daily notes, produces traceable proposals for review, detects duplicates and conflicts, and supports inspection and rollback without silently rewriting original history.

**Source of truth:** `docs/superpowers/specs/2026-12-07-fuse-design.md`, §Dreaming and §Phase 4. The spec requires recurring preference/fact/lesson/project/decision detection, duplicate/conflict handling, stale material archival, human review by default, inspectable rollback manifests, and immutable original daily history.

**Current implementation baseline:** The additive `DreamRun` schema and active-run uniqueness migrations are committed, and the manual memory-dream service plus origin-protected create/status APIs are implemented. Manual runs create evidence-backed pending proposals only. Run history/detail inspection, Memory Explorer attribution/review, guarded rollback, and scheduled queue processing with validated settings are implemented. Keep all model inference on the configured local Ollama service. Reuse existing proposal/version/conflict mechanisms rather than creating parallel persistence paths.

## Delivery sequence

### 1. Manual dream-run foundation (first implementation slice)

- [x] Add `DreamRun` persistence with status, trigger, start/finish timestamps, summary/statistics, error, and a JSON rollback manifest; link generated proposals to their run. Migration `20261209093000_memory_dream_runs` is applied and verified on `fuse_test`; it has not been applied to `fuse`.
- [x] Add a memory package service that accepts a bounded date window, reads eligible daily notes and recent user activity, calls the configured local MEMORY model, validates structured results, deduplicates against pending proposals and current document hashes, and records conflicts for incompatible proposals.
- [x] Generate only pending `MemoryProposal` rows. The dream service does not write, archive, or delete canonical memory files. Preserve source paths and evidence in each proposal.
- [x] Add a manual `POST /api/v1/memory/dream` endpoint with origin protection, date-window validation, active-run duplicate protection, and a `GET /api/v1/memory/dream/[id]` status/summary route.
- [x] Add focused package and API tests for proposal creation, malformed model output, duplicate suppression, conflict creation, source evidence, window bounds, cross-origin rejection, pending-only behavior, status lookup, and duplicate submissions.

The follow-up migration `20261209113000_dream_run_active_key` adds a unique nullable active key for in-flight manual-run deduplication. Both Phase 4 migrations are applied to `fuse_test`; neither has been applied to `fuse`.

### 2. Run inspection and controlled review

- [x] Add a run history/detail API and Memory Explorer UI for status, time window, statistics, generated proposals, conflicts, and errors.
- [x] Attribute proposal approvals, conflict records, and version snapshots to the originating dream run. Preserve existing user review as the only path that changes canonical files. Migration `20261209121500_dream_review_attribution` is applied and verified on `fuse_test`; it has not been applied to `fuse`.

### 3. Rollback

- [x] Define a rollback manifest from the exact proposal decisions and versions produced by a run.
- [x] Add a guarded rollback operation that restores versioned content or reverses archive moves where safe, records a new version/event, and reports items that cannot be reversed automatically.
- [x] Test rollback after approved updates, creates, and archives, plus partial failure and repeated rollback.

### 4. Worker scheduling and operational controls

- [x] Add the `memory-dream` queue and worker handler, with bounded concurrency, retries, cancellation/shutdown handling, and reconciliation consistent with existing worker patterns.
- [x] Add validated configuration for enablement, interval, lookback window, and batch limits. Manual runs remain available when scheduled runs are disabled.
- [x] Add schedule settings and progress/error states in the Memory Explorer.

## Cross-cutting constraints

- Originals in daily history are immutable to the dream pipeline.
- Dream output is a proposal, never an automatic canonical-file write.
- Enforce bounded input/output sizes and verify every cited evidence excerpt against the source material.
- Do not log memory contents or secrets; apply existing sensitivity handling.
- Persist a run before work begins and finalize it on success, failure, cancellation, or worker recovery.
- Add new Prisma migrations; never edit applied migrations. Apply and verify against `fuse_test` before touching the development database.
- Preserve FUSE's local-only Ollama inference path and existing approval/review semantics.

## Acceptance criteria

1. A user can start a manual dream run and inspect its durable status and summary.
2. The run produces pending, evidence-backed proposals and records duplicate/conflict outcomes without changing canonical files.
3. Failures are inspectable and do not leave runs indefinitely active after worker recovery.
4. Approved updates/archives are versioned and attributable to the dream run; rollback restores supported changes as a new recorded version.
5. Scheduled runs can be configured, disabled, retried and safely recovered.
6. Integration coverage proves duplicate submissions do not create duplicate active runs, and daily source files remain byte-for-byte unchanged.

## Review follow-up (2026-12-10)

An independent review of `3b07180..6d112fd` found one Critical and several Important issues; the fix commit `6ae306f` addresses them:

- Dream inference now uses a 180 s timeout instead of the client default, with cancellation threaded into source loading and the model call.
- Rollback processes same-target items newest-first, refuses while proposals are pending, retries a failed manifest, and never freezes an empty manifest.
- Scheduled runs use a stable active key so two workers cannot both create a scheduled run; manual runs are refused while any run is queued or running.
- Proposals can never lower an existing target's sensitivity.
- `backups/` snapshots are excluded from the memory tree and indexer.
- Regression coverage was added for source immutability/secret exclusion, cancellation, rollback ordering/guards, schedule dedupe and the manual active-run guard.

## Immediate next task

None — the Phase 4 delivery sequence is complete. Before using dreaming against the development database, apply the three Phase 4 migrations (`memory_dream_runs`, `dream_run_active_key`, `dream_review_attribution`) to `fuse`; they have only been applied to `fuse_test`.
