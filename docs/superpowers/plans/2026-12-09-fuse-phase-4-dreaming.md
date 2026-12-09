# FUSE Phase 4 — Dreaming Implementation Plan

**Status:** In progress — 2026-12-09. The first additive schema slice is implemented; service, API, and queue work remain.

**Goal:** Add scheduled and manual memory consolidation that reviews recent activity and daily notes, produces traceable proposals for review, detects duplicates and conflicts, and supports inspection and rollback without silently rewriting original history.

**Source of truth:** `docs/superpowers/specs/2026-12-07-fuse-design.md`, §Dreaming and §Phase 4. The spec requires recurring preference/fact/lesson/project/decision detection, duplicate/conflict handling, stale material archival, human review by default, inspectable rollback manifests, and immutable original daily history.

**Current implementation baseline:** Memory files, proposal persistence/review, version snapshots, conflict records and conflict resolution APIs/UI exist. No `DreamRun` model, dream service, dream API, queue handler, schedule, or run-inspection/rollback UI currently exists. Keep all model inference on the configured local Ollama service. Reuse existing proposal/version/conflict mechanisms rather than creating parallel persistence paths.

## Delivery sequence

### 1. Manual dream-run foundation (first implementation slice)

- [x] Add `DreamRun` persistence with status, trigger, start/finish timestamps, summary/statistics, error, and a JSON rollback manifest; link generated proposals to their run. Migration `20261209093000_memory_dream_runs` is applied and verified on `fuse_test`; it has not been applied to `fuse`.
- [ ] Add a memory package service that accepts a bounded date window, reads eligible daily notes and recent activity, calls the configured memory model, validates structured results, deduplicates against pending proposals and current document hashes, and records conflicts for incompatible proposals.
- [ ] Generate only pending `MemoryProposal` rows. Do not write, archive, or delete canonical memory files during consolidation. Preserve source paths and evidence in each proposal.
- [ ] Add a manual `POST /api/v1/memory/dream` endpoint with origin protection, validation, and duplicate-run protection; expose run status and summary through a `GET` route.
- [ ] Add focused package and API tests for successful proposals, malformed model output, duplicate suppression, conflict creation, source evidence, and failures. Use mocked Ollama and database dependencies where practical.

### 2. Run inspection and controlled review

- Add a run history/detail API and Memory Explorer UI for status, time window, statistics, generated proposals, conflicts, and errors.
- Attribute proposal approval and version snapshots to the originating dream run. Preserve existing user review as the only path that changes canonical files.

### 3. Rollback

- Define a rollback manifest from the exact proposal decisions and versions produced by a run.
- Add a guarded rollback operation that restores versioned content or reverses archive moves where safe, records a new version/event, and reports items that cannot be reversed automatically.
- Test rollback after approved updates, creates, and archives, plus partial failure and repeated rollback.

### 4. Worker scheduling and operational controls

- Add the `memory-dream` queue and worker handler, with bounded concurrency, retries, cancellation/shutdown handling, and reconciliation consistent with existing worker patterns.
- Add validated configuration for enablement, interval, lookback window, and batch limits. Manual runs remain available when scheduled runs are disabled.
- Add schedule settings and progress/error states in the Memory Explorer.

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

## Immediate next task

Continue delivery sequence 1 by implementing the deterministic memory-dream service interface and applying the additive migration to `fuse_test` before the manual API work. Keep the first slice manual; add scheduling only after its persistence and review flow are proven.
