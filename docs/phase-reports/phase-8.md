# Phase 8 — Hardening and Evaluation Report

**Verified:** 2026-12-24
**Implementation status:** Phase 8 hardening/evaluation scope is implemented and verified on `main` with no Prisma migration. The existing `fuse` and isolated `fuse_test` databases remain on the Phase 6 schema.

## Delivered

### Approved-root creation

- `apps/web/src/lib/approved-roots.ts` + `approved-roots.test.ts`: `resolveApprovedRootPath` expands `~`, rejects empty/NUL/relative paths, resolves `realpath`, requires an existing directory, rejects the filesystem root and user home directory, and returns the canonical path.
- `POST /api/v1/settings/roots`: origin-protected, strict `{ path, label(1..80), mode }` body; returns 201 `{ id, path, label, mode, updatedAt }`; rejects invalid/unsafe paths with 422 `INVALID_ROOT_PATH`/`INVALID_ROOT`, duplicate canonical paths with 409 `ROOT_EXISTS`, and sanitized save failures with 503 `ROOT_SAVE_FAILED`; audits `approved_root_created` with `actor: "user"`, `targetType: "approved_root"` and path/label/mode metadata.
- `apps/web/src/components/settings-workspace.tsx`: **Approved roots** card now includes the path, label and mode form with loading/error/status feedback; a successful add reloads the settings aggregate and shows the canonical root in the table.
- Integration coverage in `tests/integration/settings-api.test.ts` persists roots, verifies audit rows and duplicate rejection, and cleans up rows it creates.

### Backup and restore

- New workspace package `@fuse/backup` (`packages/backup/src/types.ts`, `service.ts`, `defaults.ts`, `index.ts`) with no new external dependencies:
  - strict Zod manifest schema (`schemaVersion: 1`) with file SHA-256/size entries, migration metadata, safe basename backup ids and safe relative path validation;
  - `createBackup` walks memory (excluding `backups/system` to avoid recursion) and optional workspace regular files, rejects symlinks, dumps PostgreSQL to `database.sql`, writes `manifest.json`, and removes a partial directory if creation fails;
  - default destination is `<memoryRoot>/backups/system/<timestamp>/`; custom destinations are canonicalized and confined to the memory root or supplied approved roots;
  - `listBackups`, `inspectBackup` and `verifyBackup` validate schema, id/directory agreement, file existence/size/hash and optional migration compatibility (`BACKUP_INCOMPATIBLE` when the backup migration is unknown);
  - `restoreFiles` verifies first, rejects workspace restore when excluded, stages sibling directories, verifies copied hashes, preserves existing `backups/system` in restored memory, atomically swaps roots, retains the previous tree as `<root>.pre-restore-<timestamp>`, and rolls back on failure;
  - `restoreDatabase` refuses an existing `fuse_restore` (`RESTORE_TARGET_EXISTS`), creates a fresh database, restores the dump with `psql --set ON_ERROR_STOP=1`, runs `prisma migrate deploy` against it, and only atomically rewrites the `.env` `DATABASE_URL=` entry when `switchConnection` is explicitly requested (`restartRequired: true`); credentials are passed through command environment, never argv or error messages.
- Routes:
  - `POST /api/v1/settings/backup` creates a memory-only backup by default, accepts optional `{ includeWorkspace }`, audits `settings_backup_created`, and maps failures to sanitized errors;
  - `GET /api/v1/settings/backups` lists summaries or returns sanitized 503 `BACKUP_UNAVAILABLE`;
  - `POST /api/v1/settings/restore` requires strict `{ backupId, confirmation: "RESTORE", restoreWorkspace?, restoreDatabase?, switchConnection? }`, rejects unsafe ids/bad confirmation with 422 `INVALID_RESTORE`, validates before changes, audits `settings_backup_restored`, and returns restored flags plus pre-restore paths.
- `apps/web/src/components/settings-workspace.tsx`: **Backup and restore** card with include-workspace checkbox, create button, backup table/empty state, restore select, workspace/database/switch checkboxes (switch disabled unless database restore), typed `RESTORE` confirmation gating the restore button, and status/error feedback. Uses existing semantic token classes only.
- `tests/e2e/phase8.spec.ts` intercepts settings APIs to exercise approved-root creation and backup creation/restore confirmation flows without performing a destructive real restore.

### Evaluation harness

- `vitest.eval.config.ts` + root `pnpm test:eval` script run `tests/evaluations/**/*.eval.test.ts` against `DATABASE_URL_TEST` with `fileParallelism: false`, Node environment and 30 s timeout.
- `packages/memory/src/retrieval.ts` exports pure `rankRetrievalCandidates` and `selectRetrievalCitations` helpers plus `RetrievalCandidate`/`RankedRetrievalCandidate`; `searchMemory` now uses them while preserving RRF scoring, importance/recency boosts, citation budget/limit, SQL candidate queries and retrieval logging. `packages/memory/src/index.ts` re-exports the helpers and types.
- Seven deterministic evaluation suites under `tests/evaluations/`:
  - `retrieval.eval.test.ts`: labelled ranking fixture (precision@3), exact citation path/line/heading metadata and token-budget/limit enforcement;
  - `extraction.eval.test.ts`: fake model output with one valid item, one low-confidence item, one unquoted-evidence item and one unsafe path; only the valid proposal is created using a temporary memory root;
  - `conflict-dedupe.eval.test.ts`: duplicate pending proposal returns the same row with no conflict; conflicting content creates a `MemoryConflict` referencing both proposals;
  - `agent-permissions.eval.test.ts`: fake agent client attempts workspace path traversal and secret-memory read; both tool results fail and no secret file content appears in sent messages, events or result;
  - `task-recovery.eval.test.ts`: stale worker claim takeover to generation 2, completed step skipped, pending step completed, stale-generation writes rejected;
  - `proactivity.eval.test.ts`: notification dedupe key returns one row; quiet-hours notification stays undelivered in-app during the window and is delivered after it ends;
  - `pressure-latency.eval.test.ts`: 48 GB memory-pressure classification, multi-model/high-pressure warnings, non-mutating tool-first model sort, and 500-candidate ranking under 1000 ms with citation budget respected.

### Optional launchd supervision

- `scripts/launchd.ts` + `scripts/launchd.test.ts`: XML-escaped `renderWorkerPlist` with default `com.fuse.worker` label, `/bin/zsh -lc` worker command, `RunAtLoad`/`KeepAlive`, stdout/stderr logs and PATH; `parseLaunchdArgs` defaults to printing only, requires `--install` before `--load`, rejects unknown flags; `runLaunchdCli` prints by default, writes the plist and log directory only with `--install`, and calls `launchctl load -w` only with `--load`.
- `docs/launchd/com.fuse.worker.plist.example`: static example template.
- `docs/runbook.md`: launchd install/print/load/unload, logs, two-process workflow and sleep caveat; approved-root, backup/restore, evaluations and known-limitations sections.

## Security guarantees

- Approved roots reject relative/NUL/missing/file/root/home paths and duplicate canonical paths; only canonical real paths are stored and every creation is audited.
- Backup walks reject symlinks; manifests are strict and every restore validates schema, id, paths, sizes, SHA-256 hashes and migration compatibility before any write or swap.
- Restore requires typed `RESTORE` confirmation, stages and verifies memory/workspace copies, retains the previous tree as a sibling `.pre-restore-*` directory and preserves existing `backups/system`; nothing is auto-deleted.
- Database restore always targets a fresh `fuse_restore` database, refuses to overwrite an existing target, passes credentials via environment rather than argv, runs migrations against the restored database, and only switches `.env` when explicitly requested.
- Backup/restore/root routes are same-origin protected and return sanitized error codes/messages; unexpected errors never echo database URLs, passwords or filesystem details.
- All new UI styling uses semantic tokens and existing classes; no raw hex colours or Tailwind were added.

## Evaluation metrics

| Evaluation | Result |
| --- | --- |
| Retrieval ranking | Precision@3 = 1.0 on the labelled fixture; ranked scores monotonically non-increasing |
| Retrieval citations | Exact path/startLine/endLine/headingPath/content match; token budget and citation limit enforced |
| Extraction filtering | Precision = 1.0, recall = 1.0 (1 valid proposal from 4 candidates); low-confidence (0.3), unquoted evidence and unsafe path rejected; unsafe target file not created |
| Conflict/dedupe | Duplicate pending proposal: 1 row, 0 conflicts; conflicting content: 1 `MemoryConflict` containing both proposal ids |
| Agent permissions | 2/2 tool calls refused (workspace traversal + secret memory); 0 secret content occurrences in messages/events/result |
| Task recovery | Stale claim takeover generation 2; pending step completed once; completed step output preserved; stale generation 1 writes rejected before and after completion |
| Proactivity | Duplicate dedupe key: 1 row; quiet-hours delivery suppressed at 02:00/02:30 and delivered in-app at 08:00 (macOS delivery false) |
| Pressure and latency | 48 GB thresholds: low at 0/10 GiB, elevated at 24 GiB, high at 34 GiB; 500 candidates ranked under 1000 ms; citations ≤8 and ≤1000 tokens with correct line ranges |

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects (2026-12-24) |
| `pnpm test` | Passed: 77 files, 429 tests, 1.13 s (2026-12-24) |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 23 files, 187 tests, 17.83 s (2026-12-24) |
| `pnpm test:eval` | Passed against isolated `fuse_test`: 7 files, 14 tests, 979 ms (2026-12-24) |
| `pnpm build` | Passed; compiled successfully in 446 ms and generated all routes including `/api/v1/settings/{roots,backup,backups,restore}` (2026-12-24) |
| `pnpm test:e2e` | Passed: 37 tests, 9.9 s (2026-12-24) |
| Migrations | None added or required |

Targeted new coverage (backup package service tests, backup/backups/restore route tests, approved-root lib/route tests) passed: 6 files, 46 tests. Launchd script tests passed: 8 tests.

## GitNexus review

- Pre-edit impact for `searchMemory`: LOW risk with 4 upstream impacts; pure extraction was additive and preserved behavior.
- `node .gitnexus/run.cjs analyze --index-only` completed on 2026-12-24.
- `node .gitnexus/run.cjs detect-changes --scope all --repo .` reported 12 tracked changed files, 58 symbols and 25 affected execution flows with risk level `critical`, driven by the new settings routes/UI and retrieval helper exports. Affected flows were reviewed: settings workspace add-root/backup/restore handlers, `searchMemory → rankRetrievalCandidates` retrieval path, approved-root route errors and existing agent/memory flows. No unexpected flow breakage was found; the full unit, integration, evaluation, build and E2E gates pass. The detect output contained no `partial: true` or `truncated: true` markers.

## Deviations and known limitations

- No Prisma migration; no `Project`/`ProjectUpdate` model or heartbeat stale-project checks (documented follow-up).
- No new `MESSAGE`/`AGENT_RUN` system-event producers, per-schedule timezones, event retry/quarantine or occurrence pruning.
- No embeddings-based skill scoring, task-level skill selection or MCP progress streaming.
- No global `/events` SSE or API alias expansion; existing documented contract deviations remain.
- Database restore always targets a fresh `fuse_restore` database and refuses to overwrite an existing one; switching `.env` requires manually restarting running web/worker processes, and the previous database is retained.
- Pre-restore memory/workspace trees and previous databases are never deleted automatically; backups are never deleted by FUSE.
- The backup API/UI destination is fixed to the memory `backups/system` directory; validated custom destinations are package-level only.
- Launchd supervision is opt-in for the worker only, does not start Docker or the web app, and stops while the machine sleeps or is powered off.
- Evaluation tests use deterministic fake models/fixtures and do not require live Ollama; backup/database restore command execution is tested through injected runners and temp directories, and no destructive live restore was performed.

## New automated coverage

- `apps/web/src/lib/approved-roots.test.ts`, `apps/web/src/app/api/v1/settings/roots/route.test.ts`: canonical path validation/security cases, origin protection, strict payload validation, duplicate/conflict/error mapping and audit.
- `packages/backup/src/service.test.ts`: manifest/hash/size verification, system-backup exclusion, workspace inclusion, destination confinement, symlink rejection, tamper/hash mismatch, migration compatibility, staged restore with retention and rollback, fresh-database restore, runner argument/env separation, `.env` rewrite and sanitized errors.
- `apps/web/src/app/api/v1/settings/{backup,backups,restore}/route.test.ts`: origin/validation handling, default and workspace backup creation, list failures, restore confirmation/payload validation, database/switch coupling, audit metadata and sanitized errors.
- `tests/evaluations/*.eval.test.ts`: seven deterministic evaluation suites described above.
- `scripts/launchd.test.ts`: plist content/escaping/labels/log paths, argument parsing and opt-in install/load behavior.
- `tests/e2e/phase8.spec.ts`: approved-root creation form and backup/restore confirmation flow with route interception.

## Exact commands run

```bash
pnpm typecheck
pnpm test
set -a && source .env && set +a
DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:integration
DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:eval
pnpm build
pnpm test:e2e
node .gitnexus/run.cjs analyze --index-only
node .gitnexus/run.cjs detect-changes --scope all --repo .
```

## Commit status

Phase 8 design, plan, implementation, tests and this report are committed together on `main` in a single commit on top of `4643709` (`feat: complete Phase 8 hardening, backup/restore and evaluations`).
