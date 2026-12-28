# Phase 8 — Hardening and Evaluation Report

**Verified:** 2026-12-24; post-implementation audit fixes verified 2026-12-28
**Implementation status:** Phase 8 hardening/evaluation scope is implemented and verified on `main` with no Prisma migration. The existing `fuse` and isolated `fuse_test` databases remain on the Phase 6 schema.

## Delivered

### Approved-root creation

- `apps/web/src/lib/approved-roots.ts` + `approved-roots.test.ts`: `resolveApprovedRootPath` expands `~`, rejects empty/NUL/relative paths, resolves `realpath`, requires an existing directory, rejects the filesystem root and user home directory, and returns the canonical path.
- `POST /api/v1/settings/roots`: origin-protected, strict `{ path, label(1..80), mode }` body; returns 201 `{ id, path, label, mode, updatedAt }`; inserts the canonical path inside a database transaction that also records the `approved_root_created` audit event; rejects invalid/unsafe paths with 422 `INVALID_ROOT_PATH`/`INVALID_ROOT`, maps unique canonical-path conflicts to 409 `ROOT_EXISTS`, and sanitized save/audit failures to 503 `ROOT_SAVE_FAILED`.
- `apps/web/src/components/settings-workspace.tsx`: **Approved roots** card now includes the path, label and mode form with loading/error/status feedback; a successful add reloads the settings aggregate and shows the canonical root in the table.
- Integration coverage in `tests/integration/settings-api.test.ts` persists roots, verifies audit rows and duplicate rejection, and cleans up rows it creates.

### Backup and restore

- New workspace package `@fuse/backup` (`packages/backup/src/types.ts`, `service.ts`, `defaults.ts`, `index.ts`) with no new external dependencies:
  - strict Zod manifest schema (`schemaVersion: 1`) with file SHA-256/size entries, migration metadata, safe basename backup ids and safe relative path validation;
  - `createBackup` walks memory (excluding `backups/system` to avoid recursion) and optional workspace regular files, rejects symlinks at source-tree and destination verification levels, rejects a destination overlapping the workspace root, skips the configured destination during workspace walks, dumps PostgreSQL to `database.sql`, writes `manifest.json`, and removes a partial directory if creation fails;
  - default destination is `<memoryRoot>/backups/system/<timestamp>/`; custom destinations are canonicalized and confined to the memory root or supplied approved roots;
  - `listBackups`, `inspectBackup` and `verifyBackup` validate schema, id/directory agreement, file existence/size/hash, every intermediate path component with `lstat`/`realpath` (rejecting symlinked scope/intermediate directories), and optional migration compatibility (`BACKUP_INCOMPATIBLE` when the backup migration is unknown);
  - `restoreFiles` verifies first, rejects workspace restore when excluded, canonicalizes existing symlink roots without replacing the link, stages sibling directories, re-checks copied hashes through no-follow reads, preserves existing `backups/system` in restored memory, swaps roots by rename, retains the previous tree as `<root>.pre-restore-<timestamp>`, and rolls back on staging/swap failure; `rollbackRestoredFiles` restores retained pre-restore trees after a later database failure;
  - `restoreDatabase` refuses an existing `fuse_restore` (`RESTORE_TARGET_EXISTS`), preflights `.env` writability before creating a database when switching, creates a fresh database, restores the dump through stdin with `psql --set ON_ERROR_STOP=1`, runs `prisma migrate deploy` against it, drops the newly created `fuse_restore` on any database/migration/switch failure, and only atomically rewrites the `.env` `DATABASE_URL=` entry when `switchConnection` is explicitly requested (`restartRequired: true`); the rewrite handles `export`/quoted entries and preserves CRLF, and credentials are passed through command environment, never argv or error messages;
  - `defaults.ts` resolves PostgreSQL client tooling per request: matching host `pg_dump`/`psql`/`createdb` versions are used when they match the server major version, otherwise a loopback connection on the configured `FUSE_DB_PORT` falls back to the tools and server inside the local `fuse-db` Compose container, streaming dump/restore data and forwarding `PGPASSWORD` via environment rather than argv; non-loopback servers or loopback connections on other ports without compatible host tools fail with a sanitized error.
- Routes:
  - `POST /api/v1/settings/backup` creates a memory-only backup by default, accepts optional `{ includeWorkspace }`, audits `settings_backup_created` best-effort after success, and maps failures to sanitized errors;
  - `GET /api/v1/settings/backups` lists summaries or returns sanitized 503 `BACKUP_UNAVAILABLE`;
  - `POST /api/v1/settings/restore` requires strict `{ backupId, confirmation: "RESTORE", restoreWorkspace?, restoreDatabase?, switchConnection? }`, rejects unsafe ids/bad confirmation with 422 `INVALID_RESTORE`, validates before changes, preflights a fresh `fuse_restore` target before file swaps when database restore is requested, rolls back restored files if the later database step fails, records best-effort `settings_backup_restored` or post-swap failure `settings_backup_restore_failed` audit events with retained paths/rollback status, and returns restored flags plus pre-restore paths.
- `apps/web/src/components/settings-workspace.tsx`: **Backup and restore** card with include-workspace checkbox, create button, backup table/empty state, restore select, workspace/database/switch checkboxes (switch disabled unless database restore), typed `RESTORE` confirmation gating the restore button, retained pre-restore path display, and status/error feedback. Uses existing semantic token classes only.
- `tests/e2e/phase8.spec.ts` intercepts settings APIs to exercise approved-root creation and backup creation/restore confirmation flows without performing a destructive real restore.

### Post-implementation audit fixes (2026-12-28)

- Backup/restore PostgreSQL tooling now prefers host `pg_dump`/`psql`/`createdb` only when all three major versions match the server, otherwise falls back to the local `fuse-db` Compose container for loopback connections with stdout/stdin file streaming; dump output paths are converted to host-side stdout streams and passwords are forwarded via environment variables, never argv.
- Manifest verification rejects symlinked scope/intermediate directories and staged copies re-check hashes with `O_NOFOLLOW` opens, closing verify-to-copy races. Backup source walks skip the configured destination from workspace walks too, and destinations overlapping the workspace root are rejected.
- Restore route checks `fuse_restore` availability before swapping files, rolls back restored memory/workspace when a later database step fails, and records a best-effort `settings_backup_restore_failed` audit event with rollback status/retained paths. Successful post-mutation audit writes remain best-effort and no longer turn a completed restore into an error response.
- Database restore preflights `.env` writability before creating `fuse_restore`, includes the `.env` switch in failure cleanup (dropping a newly created restore database), and rewrites `DATABASE_URL` for `export`/quoted forms while preserving CRLF and avoiding duplicate entries.
- Approved-root creation now inserts the row and its `approved_root_created` audit event in one transaction and maps Prisma unique conflicts (`P2002`) to `409 ROOT_EXISTS` instead of a non-atomic pre-check.
- `restoreFiles` canonicalizes existing symlink roots without replacing the link; launchd labels are validated against a safe identifier pattern/length before plist path construction; the agent-permissions evaluation cleans `MemoryRetrievalLog` rows by run id; Settings displays retained pre-restore paths.
- Live audit run against temporary memory/workspace directories and `fuse_test` with the local Compose PostgreSQL 17 container: 35/35 checks passed covering relative/duplicate root rejection, two backups with manifest/hash/migration verification, staged memory+workspace restore with `.pre-restore-*` retention and UI path display, backup preservation, database restore into `fuse_restore` (16 migrations, 39 tables), second restore target rejection before file changes, audit events, and no unexpected console errors. Test database rows, `fuse_restore`, temporary directories and audit scripts were cleaned up; production `fuse` data and root `.env` were unchanged.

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

- `scripts/launchd.ts` + `scripts/launchd.test.ts`: XML-escaped `renderWorkerPlist` with default `com.fuse.worker` label constrained to a safe identifier pattern/length before constructing the plist path, `/bin/zsh -lc` worker command, `RunAtLoad`/`KeepAlive`, stdout/stderr logs and PATH; `parseLaunchdArgs` defaults to printing only, requires `--install` before `--load`, rejects unknown flags; `runLaunchdCli` prints by default, writes the plist and log directory only with `--install`, and calls `launchctl load -w` only with `--load`.
- `docs/launchd/com.fuse.worker.plist.example`: static example template.
- `docs/runbook.md`: launchd install/print/load/unload, logs, two-process workflow and sleep caveat; approved-root, backup/restore, evaluations and known-limitations sections.

## Security guarantees

- Approved roots reject relative/NUL/missing/file/root/home paths and duplicate canonical paths; only canonical real paths are stored, and root creation plus its audit event commit in one transaction.
- Backup walks reject symlinks and workspace-root destination overlap; manifests are strict and every restore validates schema, id, paths, sizes, SHA-256 hashes and migration compatibility before any write or swap. Verification walks and staged copy reads reject symlinked files/intermediate directories (including `O_NOFOLLOW` opens) and re-check hashes during copy.
- Restore requires typed `RESTORE` confirmation, stages and verifies memory/workspace copies, swaps by rename, retains the previous tree as a sibling `.pre-restore-*` directory and preserves existing `backups/system`. If a database step after the file swap fails, files are rolled back from retained pre-restore trees; if that rollback itself fails, the error is returned, retained paths are recorded in the best-effort failure audit, and the pre-restore trees remain on disk.
- Database restore always targets a fresh `fuse_restore` database, preflights target availability before file swaps, refuses to overwrite an existing target, passes credentials via environment rather than argv, restores dumps through stdin, runs migrations against the restored database, drops a newly created `fuse_restore` on any restore/switch failure, and only switches `.env` when explicitly requested (after checking writability).
- Backup/restore/root routes are same-origin protected and return sanitized error codes/messages; unexpected errors never echo database URLs, passwords or filesystem details. Post-mutation audit writes are best-effort and do not mask already completed filesystem/database work.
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
| `pnpm typecheck` | Passed across all workspace projects (2026-12-28) |
| `pnpm test` | Passed: 78 files, 447 tests, 1.24 s (2026-12-28) |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 23 files, 187 tests, 17.07 s (2026-12-28) |
| `pnpm test:eval` | Passed against isolated `fuse_test`: 7 files, 14 tests, 965 ms (2026-12-28) |
| `pnpm build` | Passed; generated all routes including `/api/v1/settings/{roots,backup,backups,restore}` (2026-12-28) |
| `pnpm test:e2e` | Passed: 37 tests, 9.7 s (2026-12-28) |
| Migrations | None added or required |

Targeted new coverage (backup service/defaults/route tests and launchd tests) passed: 6 files, 65 tests; approved-root library/route tests are included in the full unit run.

## GitNexus review

- Pre-edit impact for `searchMemory` (Phase 8 original): LOW risk with 4 upstream impacts; pure extraction was additive and preserved behavior. Post-audit pre-edit impact checks included `restoreFiles`, `restoreDatabase`, `verifyBackup`, `renderWorkerPlist` (LOW) and `upsertApprovedRoot` (LOW); `recordAuditEvent` was ambiguous/HIGH across 28 upstream usages, so its signature and behavior were left unchanged.
- `node .gitnexus/run.cjs analyze --index-only` completed on 2026-12-28 (5,886 nodes, 13,011 edges, 204 clusters, 462 flows). The analyzer emitted its standard process-discovery budget diagnostic (280 of 480 candidate entry points unranked); this does not change the changed-symbol/process results below.
- `node .gitnexus/run.cjs detect-changes --scope all --repo .` reported 20 changed files, 84 symbols and 48 affected execution flows with risk level `critical`, driven by the backup/restore service, Settings routes/UI, docs and tests. The listed affected flows were the restore-route/tool-resolution/staging paths and settings backup/create/root flows; no unrelated production flow was affected, and the full typecheck, unit, integration, evaluation, build and E2E gates pass. The detect output contained no `partial: true` or `truncated: true` markers.

## Deviations and known limitations

- No Prisma migration; no `Project`/`ProjectUpdate` model or heartbeat stale-project checks (documented follow-up).
- No new `MESSAGE`/`AGENT_RUN` system-event producers, per-schedule timezones, event retry/quarantine or occurrence pruning.
- No embeddings-based skill scoring, task-level skill selection or MCP progress streaming.
- No global `/events` SSE or API alias expansion; existing documented contract deviations remain.
- Database restore always targets a fresh `fuse_restore` database and refuses to overwrite an existing one; switching `.env` requires manually restarting running web/worker processes, and the previous `fuse` database is retained. A newly created `fuse_restore` is dropped if a restore/migration/switch step fails.
- Pre-restore memory/workspace trees and the existing `fuse` database are never deleted automatically; backups are never deleted by FUSE. A partial backup directory is removed if backup creation fails, and a newly created `fuse_restore` is removed on database restore failure.
- The backup API/UI destination is fixed to the memory `backups/system` directory; validated custom destinations are package-level only.
- Audit writes after successful mutations are best-effort; if audit storage is unavailable, the completed mutation still returns success. Post-swap database failures record a failure audit when possible, including rollback status and retained paths.
- PostgreSQL client fallback to the local Compose container is available only for loopback database hosts on the configured `FUSE_DB_PORT`; remote servers or other local ports require matching host PostgreSQL client tools.
- Launchd supervision is opt-in for the worker only, does not start Docker or the web app, and stops while the machine sleeps or is powered off.
- Evaluation tests use deterministic fake models/fixtures and do not require live Ollama; backup/database restore command execution is covered by injected-runner package tests and by a live hardening audit using temporary memory/workspace directories and a disposable `fuse_restore` database (cleaned up afterwards), without modifying the production `fuse` database.

## New automated coverage

- `apps/web/src/lib/approved-roots.test.ts`, `apps/web/src/app/api/v1/settings/roots/route.test.ts`: canonical path validation/security cases, origin protection, strict payload validation, transactional create/audit, unique-conflict/error mapping.
- `packages/backup/src/service.test.ts`: manifest/hash/size verification, system-backup exclusion, workspace inclusion/destination overlap, symlink rejection (including intermediate directories), tamper/hash mismatch, migration compatibility, staged restore with symlink-root canonicalization/retention/rollback, fresh-database restore, `.env` rewrite (including export/quoted/CRLF and switch-failure cleanup), runner argument/env separation, streaming stdout and sanitized errors.
- `packages/backup/src/defaults.test.ts`: host-vs-container PostgreSQL tool version resolution, container arg rewriting, `pg_dump` output-file streaming and remote-server failure behavior.
- `apps/web/src/app/api/v1/settings/{backup,backups,restore}/route.test.ts`: origin/validation handling, default and workspace backup creation, list failures, restore confirmation/payload validation, database/switch coupling, target preflight/rollback/failure audit, audit metadata and sanitized errors.
- `tests/evaluations/*.eval.test.ts`: seven deterministic evaluation suites described above, including `MemoryRetrievalLog` cleanup by run id.
- `scripts/launchd.test.ts`: plist content/escaping/safe labels/log paths, argument parsing and opt-in install/load behavior.
- `tests/e2e/phase8.spec.ts`: approved-root creation form and backup/restore confirmation flow with route interception, including retained pre-restore path display.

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

Phase 8 design, plan, implementation, tests and this report were committed together on `main` in `cccd118` on top of `4643709` (`feat: complete Phase 8 hardening, backup/restore and evaluations`). Post-implementation audit hardening fixes (`2026-12-28`) are committed separately on `main`; nothing was pushed.
