# FUSE Phase 8 — Hardening and Evaluation Design

**Date:** 2026-12-24
**Status:** Approved for implementation (user requested proceeding with leftover work and Phase 8)
**Spec basis:** `docs/superpowers/specs/2026-12-07-fuse-design.md` §7, §14, §16, §17, §18, §19 (Phase 8), §20
**Plan:** `docs/superpowers/plans/2026-12-24-fuse-phase-8-hardening-evaluation.md`

**Governing principle:** hardening must reduce real risk, not add ceremony. Backups are inspectable and restores are conservative; security checks reject dangerous inputs; evaluations use deterministic fixtures and existing services; no fabricated metrics or new cloud/dependency paths.

## 1. Intent and why

Phases 0–7 delivered the product slices. Two Phase 7 items were explicitly deferred to Phase 8, and the Phase 8 roadmap item itself has not been built:

- backup and restore endpoints/UI, including safe staging and typed confirmation;
- arbitrary approved-root creation with a security design;
- hardening/evaluation coverage: security/permission tests, recovery drills, performance/memory-pressure checks and deterministic evaluations;
- optional `launchd` supervision for the worker.

Documentation also carries known limitations and contract deviations. Phase 8 closes the deferred features and adds verification that the safety properties actually hold, while leaving explicitly deferred product expansions (e.g. a `Project` model, new event producers, MCP streaming, embeddings-based skill scoring) out of this pass.

## 2. Goals

1. Add a `@fuse/backup` package that creates local system backups with:
   - memory files (excluding the system-backup subtree to avoid recursion),
   - optional workspace files,
   - a PostgreSQL plain-SQL dump,
   - the applied migration version and a manifest with SHA-256 hashes and sizes.
2. Add backup/restore API routes:
   - `POST /api/v1/settings/backup`
   - `GET /api/v1/settings/backups`
   - `POST /api/v1/settings/restore`
   Restores require typed confirmation `RESTORE`, validate manifest/hashes/migration compatibility before touching anything, restore memory (and optionally workspace) through a staging directory plus sibling swap, retain the pre-restore tree, and can restore the database into a fresh `fuse_restore` database. Never delete a backup.
3. Add `POST /api/v1/settings/roots` for creating approved roots with canonical path validation, directory checks, duplicate rejection, origin protection and audit events; add the form to Settings.
4. Add deterministic evaluation harness (`pnpm test:eval`) covering:
   - memory retrieval ranking/citation precision under a token budget;
   - extraction proposal filtering against labelled fixtures;
   - duplicate suppression and conflict creation;
   - tool permission refusal (path traversal, secret memory);
   - task completion and checkpoint recovery after a stale worker claim;
   - proactive notification dedupe and quiet-hours suppression/resume;
   - representative memory-pressure classification, model sorting and ranking latency bounds.
5. Add a recoverable optional `launchd` installer/template script for the worker with tests and runbook instructions.
6. Add Phase 8 report and update the runbook; keep `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e` green.

## 3. Non-goals

- No Prisma migration and no `Project`/`ProjectUpdate` models; heartbeat stale-project checks remain documented follow-ups.
- No new `MESSAGE`/`AGENT_RUN` system-event producers, per-schedule timezones, event retry/quarantine, or occurrence pruning.
- No embeddings-based skill scoring, task-level skill selection, or MCP progress streaming.
- No global `/events` SSE or API alias expansion; API contract deviations remain documented.
- No automatic deletion of pre-restore memory trees, workspace trees or old databases; no dropping an existing `fuse_restore`.
- No new dependencies, no Tailwind, no cloud services, no network calls in tests.

## 4. Constraints

- Local-first and offline; all mutations are same-origin protected and audited.
- Never return raw environment secrets or raw database URLs in responses/errors/log metadata. Database dump credentials are passed to `pg_dump`/`psql` via environment, not argv.
- Backup/restore paths are resolved and confined; symlinks are rejected during backup walk; relative paths inside manifests are validated against `..`/absolute traversal.
- Restore validation (manifest schema, hashes, migration compatibility, workspace availability) happens before any swap/write.
- Memory restore stages in a sibling directory, preserves existing `backups/system`, swaps atomically, and leaves the previous tree as a retained pre-restore copy.
- Database restore creates a fresh `fuse_restore` database (fails if it already exists), restores the dump, runs `prisma migrate deploy` against it, and only updates `.env` when `switchConnection` is explicitly requested; running processes still require restart.
- `launchd` is opt-in; default CLI prints the plist; installing requires `--install`; never runs as a hidden background service by default.
- No raw hex colours outside token blocks in `globals.css`; UI uses existing semantic tokens/classes.
- Evaluations are deterministic (fixed fixtures/fake clients or existing test DB), run with `DATABASE_URL_TEST` distinct from `DATABASE_URL`, and clean up rows/files they create.
- TDD: add failing tests before implementation; run GitNexus impact before editing shared symbols and `detect-changes` before commits.

## 5. Approaches considered

**A — Deferred surfaces first, then evaluations/hardening (chosen).** Build and test approved-root creation and backup/restore first because they are user-visible deferred features; then add the evaluation/hardening gate and launchd tooling. This gives verified safety primitives before writing drills that rely on them.

**B — Evaluation harness first.** Would surface regressions sooner, but leaves backup/restore and root creation unbuilt and delays the deferred product work.

**C — Documentation/tests only.** Fastest, but does not close the deferred features the user asked to finish.

**Decision:** approach **A**; user explicitly said to proceed with leftover work and Phase 8.

## 6. Architecture

### 6.1 Approved-root creation

- `apps/web/src/lib/approved-roots.ts`:
  - `ApprovedRootError` with code `INVALID_ROOT_PATH`.
  - `resolveApprovedRootPath(raw: string): Promise<string>` expands `~`, rejects NUL/empty/relative paths, resolves `realpath`, requires an existing directory, rejects filesystem root and the user home directory, returns the canonical real path.
- `POST /api/v1/settings/roots`:
  - strict body `{ path: string, label: string(1..80), mode: "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE" }`;
  - origin check → 403 `CROSS_ORIGIN`;
  - invalid body/security path → 422 `INVALID_ROOT_PATH` / `INVALID_ROOT`;
  - duplicate canonical path → 409 `ROOT_EXISTS`;
  - upsert via repository after duplicate check, audit `approved_root_created` (`actor: "user"`, `targetType: "approved_root"`, `targetId: saved.id`, metadata `{ path, label, mode }`), return 201 `{ id, path, label, mode, updatedAt }`;
  - database/path failures return sanitized 503 `ROOT_SAVE_FAILED` / 422 as appropriate.
- Settings UI adds an accessible form (path, label, mode select, submit) and reloads settings on success; errors/status use existing classes.

### 6.2 Backup package

`packages/backup` (workspace package `@fuse/backup`) depends on `@fuse/config`, `@fuse/database`, `zod`.

`src/types.ts`:
- `BACKUP_SCHEMA_VERSION = 1`, `BACKUP_MANIFEST_FILE = "manifest.json"`, `BACKUP_DATABASE_FILE = "database.sql"`.
- `BackupScope = "memory" | "workspace" | "database"`.
- `BackupManifest` (strict Zod):
  ```ts
  {
    schemaVersion: 1,
    id: string, // safe basename
    createdAt: string, // ISO
    includeWorkspace: boolean,
    database: {
      dumpFile: "database.sql",
      latestMigration: string | null,
      migrationCount: number // nonnegative int
    },
    files: Array<{ scope: "memory" | "workspace" | "database"; path: string; sha256: string; size: number }>
  }
  ```
- `BackupSummary`: `{ id, createdAt, includeWorkspace, fileCount, totalBytes, latestMigration, migrationCount, backupDir }`.
- `BackupError extends Error` with typed `code` union:
  `BACKUP_NOT_FOUND | BACKUP_INVALID | BACKUP_INCOMPATIBLE | BACKUP_HASH_MISMATCH | BACKUP_PATH_UNSAFE | RESTORE_TARGET_EXISTS | RESTORE_FAILED | DATABASE_DUMP_FAILED | ENV_UPDATE_FAILED`.
- `BackupCommandRunner` type `(command, args, { env?, cwd? }) => Promise<{ stdout; stderr }>`.

`src/service.ts`:
- `createBackup(options: CreateBackupOptions): Promise<BackupSummary>`:
  - options `memoryRoot`, `workspaceRoot`, `includeWorkspace`, `destinationRoot?`, `approvedRoots?`, `now?`, `backupId?`, `dumpDatabase(destinationFile)`, `getMigrationInfo()`.
  - default destination `memoryRoot/backups/system/<id>`; custom destination must be inside `memoryRoot` or one of `approvedRoots` (canonical path validation).
  - rejects symlinks during walk; copies regular files only; skips memory `backups/system` directory.
  - creates `database.sql` via `dumpDatabase`, hashes all files, writes `manifest.json`.
  - returns summary; never leaves a half-written backup directory on failure (remove partial directory created by this call).
- `listBackups(memoryRoot): Promise<BackupSummary[]>`: scans `backups/system/*/manifest.json`, ignores malformed, sorts created desc then id.
- `inspectBackup(backupDir): Promise<BackupSummary>`: validates manifest and returns summary.
- `verifyBackup(backupDir, { knownMigrations? } = {}): Promise<BackupManifest>`:
  - validates manifest schema/id/dir name;
  - every path is safe relative; every listed file exists with matching size and SHA-256;
  - when `knownMigrations` supplied, backup `latestMigration` must be `null` if current has none or present in known migrations; otherwise `BACKUP_INCOMPATIBLE`.
- `restoreFiles(backupDir, options: { memoryRoot, workspaceRoot, restoreWorkspace }): Promise<{ memoryPreRestorePath: string | null; workspacePreRestorePath: string | null }>`:
  - verifies backup first;
  - rejects `restoreWorkspace` when manifest excluded workspace;
  - builds sibling staging dirs, copies manifest files by scope, verifies copied hashes, copies existing `memoryRoot/backups/system` into memory staging so backups survive swap;
  - renames current root to `<root>.pre-restore-<stamp>` (retained) and staging to root; rolls back on failure; returns pre-restore paths.
- `restoreDatabase(backupDir, options: { env: AppEnv; knownMigrations?: string[]; envFilePath?: string; switchConnection?: boolean; runCommand?: BackupCommandRunner }): Promise<{ databaseName: "fuse_restore"; switched: boolean; restartRequired: boolean }>`:
  - verifies backup;
  - derives maintenance/restore connection URLs from `DATABASE_URL` without logging secrets;
  - checks `fuse_restore` does not exist (`RESTORE_TARGET_EXISTS`), creates it, restores dump with `psql --set ON_ERROR_STOP=1`, runs `prisma migrate deploy` against it;
  - if `switchConnection`, atomically rewrites the `DATABASE_URL=` entry in `.env` to the restored URL, preserving all other lines; returns `switched: true, restartRequired: true`; otherwise `switched: false, restartRequired: false`.
  - default runner uses `child_process.execFile` with credentials in `PGPASSWORD` env; errors are sanitized to `BackupError` messages without URLs/stderr.

`src/defaults.ts`:
- `createSystemBackup(options?: { includeWorkspace?: boolean }): Promise<BackupSummary>` using `loadEnv()`, `db` migration lookup, and default pg_dump runner.
- Re-exports list/inspect/verify/restore with defaults; routes use this module so unit tests can mock it.

### 6.3 Backup/restore routes and UI

- `POST /api/v1/settings/backup`:
  - origin-protected; body optional `{ includeWorkspace?: boolean }` strict, default false;
  - calls `createSystemBackup({ includeWorkspace })`; audit `settings_backup_created` targetType `system_backup` targetId summary.id metadata `{ includeWorkspace, fileCount, totalBytes, latestMigration }`; returns 201 summary;
  - errors map `BackupError` to sanitized 4xx/5xx, generic 503 `BACKUP_FAILED`.
- `GET /api/v1/settings/backups`:
  - returns `listSystemBackups()` summaries; failure 503 `BACKUP_UNAVAILABLE`.
- `POST /api/v1/settings/restore`:
  - origin-protected; strict body `{ backupId, confirmation: "RESTORE", restoreWorkspace?: boolean, restoreDatabase?: boolean, switchConnection?: boolean }`;
  - rejects unsafe `backupId` and bad confirmation with 422 `INVALID_RESTORE`; missing backup 404 `BACKUP_NOT_FOUND`;
  - validates backup before changes (including workspace availability), then restores files and/or database; `switchConnection` only valid when `restoreDatabase` is true;
  - audit `settings_backup_restored` targetType `system_backup` targetId backupId metadata `{ restoreWorkspace, restoreDatabase, switchedDatabase, memoryPreRestorePath, workspacePreRestorePath }`;
  - returns `{ ok: true, backupId, restoredMemory: true, restoredWorkspace, restoredDatabase, switchedDatabase, restartRequired, preRestorePaths }`; errors sanitized.
- Settings UI adds:
  - **Backup and restore** card: create backup form (`include workspace` checkbox, `Create backup` button), backup list (or empty state), restore form with backup select, workspace checkbox, database checkbox, connection switch checkbox (disabled unless database restore), confirmation input (`Type RESTORE to confirm`), restore button disabled until confirmation matches; role=status/error feedback. Uses existing settings form/button/table classes; no raw colours.
- Unit route tests mock `@fuse/backup` defaults; integration tests for approved-root POST; package unit tests cover backup/restore files/hashes/symlink/migration/database runner/env rewrite.

### 6.4 Evaluation harness and hardening tests

- Add pure exports in `packages/memory/src/retrieval.ts`:
  - `rankRetrievalCandidates(keyword, semantic, now?): Array<{ candidate; score }>` (RRF + importance/recency boosts);
  - `selectRetrievalCitations(ranked, { limit?, tokenBudget? }): MemoryCitation[]`;
  - `searchMemory` uses these helpers (behavior unchanged).
- `vitest.eval.config.ts` includes `tests/evaluations/**/*.eval.test.ts`, uses `tests/integration/setup-env.ts`, `fileParallelism: false`.
- `pnpm test:eval` script.
- Evaluation tests:
  1. `retrieval.eval.test.ts` — labelled chunk fixture; precision@k and citation path/line correctness; token budget.
  2. `extraction.eval.test.ts` — fake model extraction JSON with one valid quote/confidence, one low-confidence, one unquoted evidence, one unsafe path; only valid proposal created (precision/recall 1.0); temp memory root via env override.
  3. `conflict-dedupe.eval.test.ts` — duplicate proposal returns same row; conflicting content creates `MemoryConflict`.
  4. `agent-permissions.eval.test.ts` — `runAgentTurn` with fake client tool calls for path traversal workspace read and secret memory read; both refused, no file content leaked; approved root seeded in test DB and cleaned.
  5. `task-recovery.eval.test.ts` — claimed task with completed step + pending step, stale worker claim takeover (generation 2), `executeTask` skips completed step, completes pending, stale generation writes rejected.
  6. `proactivity.eval.test.ts` — duplicate notification deduped; quiet-hours notification suppressed until window ends; DB cleanup.
  7. `pressure-latency.eval.test.ts` — `classifyMemoryPressure`/`buildModelWarnings` on representative 48 GB assignments; `sortInstalledModels`; ranking 500 candidates latency sanity bound (<1000 ms) and budget respected.
- Additional hardening coverage via package/route/integration tests above (backup tamper/migration, root path security, existing security suites remain green).

### 6.5 Optional launchd supervision

- `scripts/launchd.ts`:
  - `renderWorkerPlist({ repoRoot, nodePath, pnpmPath, logDir, label?, pathEnv? }): string` with XML escaping, `Label` default `com.fuse.worker`, `/bin/zsh -lc` command `cd '<escaped repo>' && exec '<escaped pnpm>' dev:worker`, `RunAtLoad`, `KeepAlive`, stdout/stderr logs under `logDir`.
  - CLI default prints plist; `--install` writes `~/Library/LaunchAgents/com.fuse.worker.plist` (mkdir log dir); `--load` optionally runs `launchctl load -w <plist>` after install; prints next steps. No hidden auto-start by default.
- `scripts/launchd.test.ts` checks plist content, escaping, log paths and default/install argument parsing helper.

### 6.6 Documentation

- Add Phase 8 report (`docs/phase-reports/phase-8.md`) with delivered items, verification commands/results, security notes, evaluation metrics, deviations/known limitations, and exact commands.
- Update `docs/runbook.md` with backup/restore, approved-root creation, evaluations, launchd instructions and remaining known limitations.
- Update Phase 7 report's deferred notes only if needed to point to Phase 8 completion; keep historical reports accurate.

## 7. API contracts (new)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/v1/settings/roots` | Create approved root (canonical existing dir) |
| POST | `/api/v1/settings/backup` | Create system backup |
| GET | `/api/v1/settings/backups` | List system backups |
| POST | `/api/v1/settings/restore` | Validate and restore memory/workspace/database |

Errors use `{ error: { code, message } }`. New codes: `INVALID_ROOT`, `INVALID_ROOT_PATH`, `ROOT_EXISTS`, `ROOT_SAVE_FAILED`, `INVALID_BACKUP`, `BACKUP_FAILED`, `BACKUP_UNAVAILABLE`, `INVALID_RESTORE`, `BACKUP_NOT_FOUND`, `BACKUP_INCOMPATIBLE`, `BACKUP_HASH_MISMATCH`, `RESTORE_TARGET_EXISTS`, `RESTORE_FAILED`.

## 8. Testing and verification

- New unit tests: approved-roots lib/route/UI? route + launchd + backup service.
- New integration tests: approved-root POST persistence/audit/duplicates; backup package filesystem logic (temp dirs); evaluation suite against `fuse_test`.
- E2E: extend `tests/e2e/phase7.spec.ts` or add `tests/e2e/phase8.spec.ts` with route interception for settings root form and backup/restore controls (no destructive real restore). Update existing settings section expectations if headings change.
- Gates: `pnpm typecheck`, `pnpm test`, `pnpm test:integration` (with `DATABASE_URL_TEST`), `pnpm test:eval` (with `DATABASE_URL_TEST`), `pnpm build`, `pnpm test:e2e`.
- GitNexus: impact before edits to shared symbols (`searchMemory`, `runAgentTurn` if touched, etc.), fresh `analyze --index-only`, then `detect-changes --scope all --repo .` before commit with no `partial: true`/`truncated: true`.

## 9. Builder calls already made

- Database restore does **not** delete or overwrite the existing database; it restores into fresh `fuse_restore` and requires a pre-existing target to be absent. Connection switching is opt-in (`switchConnection`), updates `.env` atomically and reports `restartRequired: true`.
- Backup destination through the API is fixed to `Fuse-Memory/backups/system/<id>`; the package supports validated custom destinations for future use but the UI/API does not expose arbitrary destination paths.
- Restoring memory retains the previous tree as a sibling `.pre-restore-<timestamp>` directory instead of deleting it, and copies existing `backups/system` into the restored tree so backups survive.
- Approved-root security rejects filesystem root and home directory; it stores canonical real paths and rejects duplicates rather than silently overwriting mode/label.
- Launchd installer is opt-in and refuses to run `launchctl` unless `--load` is passed.
- Evaluation suite intentionally uses deterministic fake models and existing services rather than live Ollama.
