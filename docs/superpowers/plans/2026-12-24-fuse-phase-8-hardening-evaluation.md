# FUSE Phase 8 — Hardening and Evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the deferred Phase 7 surfaces (approved-root creation, system backup/restore) and complete Phase 8 hardening/evaluation/launchd work with deterministic verification.

**Architecture:** Add canonical-path approved-root creation; add a dependency-injected `@fuse/backup` package with hash/migration-verified manifests, staged sibling swaps and fresh-`fuse_restore` database restoration; expose origin-protected routes and Settings controls; add pure retrieval ranking exports plus a `pnpm test:eval` deterministic evaluation suite; add opt-in launchd script/template and documentation.

**Tech Stack:** Next.js 16 app router, React 19, TypeScript strict, Zod, Vitest, Playwright, Prisma/PostgreSQL, Node `fs`/`crypto`/`child_process`, custom CSS only (no Tailwind).

**Spec:** `docs/superpowers/specs/2026-12-24-fuse-phase-8-hardening-evaluation-design.md`

## Global Constraints

- No new dependencies, no Tailwind, no raw hex colours outside token blocks, no cloud calls.
- Mutating APIs call `isSameOriginMutation(request)` and return `{ error: { code, message } }`.
- Never expose raw database URLs, passwords or env secrets in responses/errors/audit metadata. Pass DB credentials via env to `pg_dump`/`psql`, not argv.
- Backup manifest is strict Zod; restore validates schema, safe paths, hashes, sizes and migration compatibility before any write/swap.
- Restores never delete pre-restore trees/backups; database restore refuses an existing `fuse_restore`.
- Approved-root creation rejects relative paths, NUL, missing/non-directory paths, filesystem root/home, duplicates; stores canonical realpath and audits.
- Launchd CLI defaults to printing plist; `--install` writes the plist; `--load` is required to invoke `launchctl`.
- Evaluations run with `DATABASE_URL_TEST` distinct from `DATABASE_URL`, use deterministic fixtures/fake models, and clean up rows/temp dirs.
- TDD: failing test first, verify failure reason, then implement. Run GitNexus impact before editing shared symbols and `detect-changes --scope all --repo .` before commits.

## Review Focus

- **Backup path safety:** a malicious/corrupt manifest with `../`, absolute paths or symlinks must be rejected during verification/restore, and custom destination must be inside an approved root/memory root.
- **Tamper/migration mismatch:** modified backup file or backup from an unknown future migration must fail validation before any swap/database creation.
- **Restore failure recovery:** if a swap or database step fails, the original memory/workspace tree and existing databases remain usable; no partial/empty tree left behind.
- **Approved-root bypass:** symlink to directory is canonicalized, filesystem root/home rejected, duplicate path returns 409, cross-origin/invalid payload writes nothing and writes no audit.
- **Evaluation isolation:** every eval test cleans DB rows/temp dirs and cannot touch `.env`, real memory/workspace dirs or development database.

---

### Task 1: Approved-root creation (security helper, route, Settings UI)

**Files:**
- Create: `apps/web/src/lib/approved-roots.ts`
- Create: `apps/web/src/lib/approved-roots.test.ts`
- Create: `apps/web/src/app/api/v1/settings/roots/route.test.ts` (expand existing)
- Modify: `apps/web/src/app/api/v1/settings/roots/route.ts`
- Modify: `apps/web/src/components/settings-workspace.tsx`
- Modify: `apps/web/src/app/globals.css` only if needed for existing form classes (no new raw hex)
- Modify: `tests/integration/settings-api.test.ts`

**Interfaces:**
- `resolveApprovedRootPath(raw: string): Promise<string>` expands `~`, rejects empty/NUL/relative, resolves `realpath`, requires existing directory, rejects filesystem root and `os.homedir()`, returns canonical path; throws `ApprovedRootError`.
- `ApprovedRootError` with `code: "INVALID_ROOT_PATH"`.
- `POST /api/v1/settings/roots`: body strict `{ path, label: string(1..80), mode: "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE" }`; errors 403 `CROSS_ORIGIN`, 422 `INVALID_ROOT_PATH` or `INVALID_ROOT`, 409 `ROOT_EXISTS`, 503 `ROOT_SAVE_FAILED`; success 201 `{ id, path, label, mode, updatedAt }`, audit `approved_root_created`.

- [ ] **Step 1: Write failing helper and route tests**

Cover: relative path rejected; NUL rejected; missing/file/root/home rejected; symlink canonicalized to real target; valid temp directory returns realpath; route rejects cross-origin/invalid/duplicate; route creates and audits; route maps DB failure to 503.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm exec vitest run apps/web/src/lib/approved-roots.test.ts apps/web/src/app/api/v1/settings/roots/route.test.ts`
Expected: FAIL (helper/route POST missing).

- [ ] **Step 3: Implement helper and route**

Use `expandHome` from `@fuse/config`; `fs.realpath` + `fs.stat`; mock-friendly imports. Route checks `listApprovedRoots` for canonical duplicate, calls `upsertApprovedRoot`, `recordAuditEvent`, returns ISO `updatedAt`.

- [ ] **Step 4: Add Settings approved-root form**

Add controlled inputs path/label/mode, submit POST, role=status/error, reload settings via existing `load`, clear form on success. Preserve existing read-only table text/links.

- [ ] **Step 5: Run unit tests and typecheck**

Run: `pnpm exec vitest run apps/web/src/lib/approved-roots.test.ts apps/web/src/app/api/v1/settings/roots/route.test.ts && pnpm --filter @fuse/web typecheck`
Expected: PASS.

- [ ] **Step 6: Add integration coverage**

Extend `tests/integration/settings-api.test.ts`: create temp dir, POST root route, assert DB row/audit then cleanup root/audit/temp dir; assert duplicate 409; assert existing GET includes root metadata. Run with isolated DB later.

---

### Task 2: `@fuse/backup` package and unit tests

**Files:**
- Create: `packages/backup/package.json`, `packages/backup/tsconfig.json`
- Create: `packages/backup/src/types.ts`
- Create: `packages/backup/src/service.ts`
- Create: `packages/backup/src/defaults.ts`
- Create: `packages/backup/src/index.ts`
- Create: `packages/backup/src/service.test.ts`
- Modify: root `package.json` only if needed for workspace typecheck (pnpm `-r` picks up automatically)

**Interfaces:**
- Constants/types/errors exactly as design §6.2.
- `createBackup`, `listBackups`, `inspectBackup`, `verifyBackup`, `restoreFiles`, `restoreDatabase` from `service.ts`.
- Defaults: `createSystemBackup`, `listSystemBackups`, `inspectSystemBackup`, `verifySystemBackup`, `restoreSystemFiles`, `restoreSystemDatabase` from `defaults.ts`.

- [ ] **Step 1: Write failing service tests**

Use temp dirs and injected `dumpDatabase`/`getMigrationInfo`/`runCommand`. Cover: backup includes memory files excluding `backups/system`, optional workspace, `database.sql`, manifest hashes/sizes/migration; list/inspect summaries; tamper detection; unsafe manifest path rejection; unknown migration incompatibility; symlink refusal; partial backup cleanup; restoreFiles restores memory/workspace, retains pre-restore paths and copies existing `backups/system`; restores reject workspace when not backed up; restoreDatabase refuses existing target, creates fresh db, restores dump, runs migrate deploy, optional `.env` rewrite preserves other lines and never exposes URL in returned object; sanitized errors.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm exec vitest run packages/backup/src/service.test.ts`
Expected: FAIL (package/files missing).

- [ ] **Step 3: Implement types/service/defaults**

Use `node:fs/promises`, `node:crypto`, `node:path`, `node:os`, `zod`. Default runner wraps `execFile` (promisified) with `env` and cwd; default dump parses `DATABASE_URL` into host/port/user/database + `PGPASSWORD` env. Default migration lookup queries `_prisma_migrations` via `db.$queryRaw` and never logs SQL/URL. `.env` update writes temp file + rename.

- [ ] **Step 4: Add helper coverage for defaults env rewrite and command builder (injected runner)**

Verify `restoreDatabase` called with `switchConnection: true` updates explicit temp `.env` path; `switchConnection: false` leaves file unchanged; errors don't contain password.

- [ ] **Step 5: Run package tests and workspace typecheck**

Run: `pnpm exec vitest run packages/backup/src/service.test.ts && pnpm -r typecheck`
Expected: PASS (install workspace link via existing pnpm lockfile-only? run `pnpm install --offline` if needed).

---

### Task 3: Backup/restore API routes and Settings UI

**Files:**
- Create: `apps/web/src/app/api/v1/settings/backup/route.ts` + `route.test.ts`
- Create: `apps/web/src/app/api/v1/settings/backups/route.ts` + `route.test.ts`
- Create: `apps/web/src/app/api/v1/settings/restore/route.ts` + `route.test.ts`
- Modify: `apps/web/src/components/settings-workspace.tsx`
- Modify: `apps/web/package.json` / root package? Add `@fuse/backup` dependency to web package
- Create: `tests/e2e/phase8.spec.ts` (or extend `phase7.spec.ts`)

**Interfaces:**
- Routes as design §6.3; error codes listed.
- UI card headings: "Backup and restore"; labels/buttons as design §6.3 (`Create backup`, `Type RESTORE to confirm`, `Restore selected backup`).

- [ ] **Step 1: Write failing route tests**

Mock `@fuse/backup` defaults. Test origin 403, strict invalid bodies 422, create backup 201 + audit, list 200/503, restore validation (bad confirmation/id, switchConnection without restoreDatabase, missing backup 404, incompatible 409, generic 503), success audit + response, no raw secrets in bodies.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm exec vitest run apps/web/src/app/api/v1/settings/backup/route.test.ts apps/web/src/app/api/v1/settings/backups/route.test.ts apps/web/src/app/api/v1/settings/restore/route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement routes**

Use `isSameOriginMutation`, `loadEnv`, `db`/`recordAuditEvent`, `@fuse/backup` defaults, `path` for backup dir resolution with `BACKUP_ID_PATTERN = /^[0-9A-Za-z._-]+$/`. Validate backup existence via `inspectSystemBackup` / `verifySystemBackup` and restore workspace availability before mutations. Map `BackupError.code` to sanitized responses. Never return `DATABASE_URL`/password/env.

- [ ] **Step 4: Add Settings UI card**

Fetch `/api/v1/settings/backups` alongside settings; handle independent load error; create form (include workspace checkbox, button), empty/list state with select, restore form (backup select, workspace checkbox disabled when not included, database checkbox, switch connection checkbox disabled unless database, confirmation input, disabled restore button until `RESTORE`), status/error. Reload settings/backups after create/restore; do not auto-reload memory app state after restore.

- [ ] **Step 5: Add E2E coverage**

Intercept `/api/v1/settings/roots` (POST) and backup/restore endpoints in Playwright for UI behavior: add root form submission success; backup create shows backup; restore button requires `RESTORE`, submits payload with confirmation; no real backup/restore mutation. Update existing settings heading assertions if needed.

- [ ] **Step 6: Run route tests and typecheck**

Run: `pnpm exec vitest run apps/web/src/app/api/v1/settings/backup/route.test.ts apps/web/src/app/api/v1/settings/backups/route.test.ts apps/web/src/app/api/v1/settings/restore/route.test.ts && pnpm --filter @fuse/web typecheck`
Expected: PASS.

---

### Task 4: Retrieval pure helpers + evaluation harness

**Files:**
- Modify: `packages/memory/src/retrieval.ts`
- Modify: `packages/memory/src/index.ts`
- Add: `vitest.eval.config.ts`
- Modify: root `package.json` add `"test:eval": "vitest run -c vitest.eval.config.ts"`
- Create: `tests/evaluations/retrieval.eval.test.ts`
- Create: `tests/evaluations/extraction.eval.test.ts`
- Create: `tests/evaluations/conflict-dedupe.eval.test.ts`
- Create: `tests/evaluations/agent-permissions.eval.test.ts`
- Create: `tests/evaluations/task-recovery.eval.test.ts`
- Create: `tests/evaluations/proactivity.eval.test.ts`
- Create: `tests/evaluations/pressure-latency.eval.test.ts`

**Interfaces:**
- `rankRetrievalCandidates(keyword: RetrievalCandidate[], semantic: RetrievalCandidate[], now?: number): Array<{ candidate: RetrievalCandidate; score: number }>`
- `selectRetrievalCitations(ranked, options?: { limit?: number; tokenBudget?: number }): MemoryCitation[]`
- `RetrievalCandidate` type fields matching DB rows (`chunkId`, `relativePath`, `headingPath`, `startLine`, `endLine`, `content`, `importance`, `updatedAt`).
- `searchMemory` output unchanged.

- [ ] **Step 1: Run GitNexus impact for `searchMemory` before editing retrieval**

Run: `node .gitnexus/run.cjs impact "searchMemory" --direction upstream --repo .`
Report callers/risk; proceed with additive pure extraction preserving behavior.

- [ ] **Step 2: Write failing eval tests**

Fixtures exactly as design §6.4. Each DB-touching test cleans rows it creates in `afterEach`/`afterAll` and restores env vars/temp dirs. `extraction.eval.test.ts` sets `FUSE_MEMORY_DIR` to temp dir (and restores). `agent-permissions.eval.test.ts` seeds approved root row, cleans audit/root. `pressure-latency.eval.test.ts` asserts pressure thresholds, warnings text, tool-first sorting, 500-candidate ranking <1000 ms and budget respected.

- [ ] **Step 3: Run eval tests to verify failure**

Run: `set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:eval`
Expected: FAIL (helpers/config missing).

- [ ] **Step 4: Implement pure retrieval helpers**

Refactor `searchMemory` to map rows to `RetrievalCandidate`, call `rankRetrievalCandidates` and `selectRetrievalCitations`; preserve SQL logging candidates/selected and exact scoring/budget behavior. Export new helpers from `@fuse/memory`.

- [ ] **Step 5: Configure eval script and run**

Run: `set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:eval`
Expected: PASS all eval files.

- [ ] **Step 6: Run existing memory tests**

Run: `pnpm exec vitest run packages/memory/src`
Expected: PASS (no behavior regression).

---

### Task 5: Optional launchd worker supervision

**Files:**
- Create: `scripts/launchd.ts`
- Create: `scripts/launchd.test.ts`
- Create: `docs/launchd/com.fuse.worker.plist.example` (optional example from renderer)
- Modify: `docs/runbook.md`

**Interfaces:**
- `renderWorkerPlist(config: { repoRoot: string; nodePath: string; pnpmPath: string; logDir: string; label?: string; pathEnv?: string }): string`
- `parseLaunchdArgs(argv: string[]): { install: boolean; load: boolean; print: boolean }`
- CLI default prints plist; `--install` writes `~/Library/LaunchAgents/com.fuse.worker.plist` and log dir; `--load` requires `--install`, invokes `launchctl load -w <path>`.

- [ ] **Step 1: Write failing script tests**

Test XML escaping, label default/override, command quoting, log paths, arg parsing (`--install`, `--load`, default print, `--load` without install rejects), no `launchctl` call without `--load`.

- [ ] **Step 2: Implement script and run tests**

Run: `pnpm exec vitest run scripts/launchd.test.ts && pnpm typecheck`
Expected: PASS.

- [ ] **Step 3: Update runbook**

Document optional install/load/unload, logs, two-process workflow, environment requirements, and that machine sleep still stops work.

---

### Task 6: Documentation, full verification, GitNexus, commit

**Files:**
- Create: `docs/phase-reports/phase-8.md`
- Modify: `docs/runbook.md`
- Modify: `docs/phase-reports/phase-7.md` only if needed to note Phase 8 follow-ups completed (keep historical accuracy)
- Create/update ledger `.superpowers/sdd/2026-12-24-fuse-phase-8/progress.md`

- [ ] **Step 1: Run all gates**

Run in order:
- `pnpm typecheck`
- `pnpm test`
- `set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:integration`
- `set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:eval`
- `pnpm build`
- `pnpm test:e2e` (ensure port 3210 free)
Expected: all pass; record exact counts/timings.

- [ ] **Step 2: Run GitNexus before commit**

Run: `node .gitnexus/run.cjs analyze --index-only` then `node .gitnexus/run.cjs detect-changes --scope all --repo .`
Expected: no `partial: true`/`truncated: true`; review affected flows/risk and record in report.

- [ ] **Step 3: Write Phase 8 report from actual results**

Include delivered items, security guarantees, evaluation metrics, verification table with actual counts, deviations/known limitations (Project model, event producers, aliases, MCP streaming, skill embeddings, per-schedule timezone, launchd sleep behavior, auto DB switch restart requirement), and exact commands.

- [ ] **Step 4: Commit**

`git add -A && git commit -m "feat: complete Phase 8 hardening, backup/restore and evaluations"` after confirming `git diff --check` clean and no secret files staged.
