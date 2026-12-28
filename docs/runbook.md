# FUSE local runbook

## Prerequisites

- Node.js 22.12+, 24+, or 26+ (`package.json` engines).
- pnpm 10.28.1 (`packageManager` in `package.json`).
- Docker Desktop with Docker Compose.
- Ollama at `http://127.0.0.1:11434` (optional for setup verification, required for inference).

## Initial setup

```sh
pnpm setup
```

This installs workspace dependencies, generates `.env` if absent, chooses an available database port starting at 55432, starts the dedicated `fuse-db` container, applies Prisma migrations and runs `setup:verify`. The verifier checks the local fuse database URL/credentials, database connectivity, pgvector and Ollama. Ollama being offline is a warning; database or configuration failures stop setup.

`pnpm tsx scripts/init-env.ts --force` regenerates `.env`; it does not remove or reset the FUSE database. Do not regenerate credentials while a database volume contains data unless following the recovery procedure below.

## Start services

```sh
pnpm dev            # web and worker
pnpm dev:web        # web only
pnpm dev:worker     # worker only
```

The web app binds to `127.0.0.1:3210`. The worker is a separate long-lived Node process. Start Docker first with `pnpm db:up` when running only one process. `pnpm db:down` stops the FUSE Compose service and retains its named `fuse_pgdata` volume.

## Optional launchd worker supervision

FUSE normally runs as two processes (`pnpm dev` starts web and worker together). On macOS you can optionally keep only the worker supervised by launchd while the web app runs separately. The installer is opt-in: printing the plist does not write files or load anything, and `--load` is required to call `launchctl`.

```sh
pnpm tsx scripts/launchd.ts                         # print the plist (default, non-mutating)
pnpm tsx scripts/launchd.ts --install               # write ~/Library/LaunchAgents/com.fuse.worker.plist
pnpm tsx scripts/launchd.ts --install --load        # install, then launchctl load -w
launchctl unload -w ~/Library/LaunchAgents/com.fuse.worker.plist  # stop and unload
```

Logs are written to `~/Library/Logs/Fuse/fuse-worker.out.log` and `fuse-worker.err.log`. Keep the FUSE database reachable (`pnpm db:up` or Docker Desktop running) and keep `.env` in the repository root; launchd does not start Docker or the web server. A sleeping or powered-off machine still stops all FUSE work until it wakes.

A static template is available at `docs/launchd/com.fuse.worker.plist.example`; prefer the script so paths and XML escaping match your machine.

## Approved roots

Add an approved root from **Settings → Approved roots** or with `POST /api/v1/settings/roots` (`{ "path": "/absolute/dir", "label": "…", "mode": "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE" }`). The path must be an existing absolute directory (a leading `~` expands to the home directory). Relative or NUL-containing paths, missing paths, regular files, `/`, your home directory and duplicate canonical paths are rejected. The canonical real path is inserted together with its `approved_root_created` audit event in one database transaction; the unique path constraint maps duplicate races to `409 ROOT_EXISTS`.

## Backups and restore

Open **Settings → Backup and restore** or use the settings API:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/settings/backup` | Create a system backup (optional `{ "includeWorkspace": true }`) |
| `GET` | `/api/v1/settings/backups` | List system backups |
| `POST` | `/api/v1/settings/restore` | Validate and restore memory/workspace/database |

Backups are written to `${FUSE_MEMORY_DIR}/backups/system/<timestamp>/` and contain memory files, optional workspace files, `database.sql`, and `manifest.json` with SHA-256 hashes, sizes and migration metadata. System backups and the configured backup destination are excluded from every source walk to avoid recursion; a backup destination that overlaps the workspace root is rejected. Never delete or edit a backup directory you may need for recovery.

Backup and restore use PostgreSQL client tools matching the database server's major version. FUSE checks compatible host `pg_dump`/`psql`/`createdb` tools first and otherwise falls back to the tools bundled in the local `fuse-db` Compose container when `DATABASE_URL` points at a loopback host on the configured `FUSE_DB_PORT`, streaming dump output and restore input across the container boundary. This keeps Docker Compose as the only database prerequisite for the default local setup. A non-loopback/remote database server or a loopback server on another port requires matching host PostgreSQL tools.

Restore requires the typed confirmation `RESTORE` and validates the manifest, hashes, migration compatibility and workspace availability before changing anything. Manifest verification rejects symlinks at file and intermediate-directory levels; staged copies use no-follow reads and re-check size/hashes. If database restore is requested, FUSE also verifies `fuse_restore` does not already exist before changing memory or workspace files. Memory (and optionally workspace) restore stages into sibling directories, verifies copies, swaps by rename, preserves the existing `backups/system` inside the restored memory tree, and keeps the previous tree as a retained sibling named `<root>.pre-restore-<timestamp>`. Existing symlinked memory/workspace root paths are canonicalized so the link itself is not replaced. If a database step fails after the file swap, the route attempts to roll back memory/workspace from the retained pre-restore trees; if rollback itself fails, the error is still returned and the retained `.pre-restore-*` tree remains recoverable.

Database restore always targets a fresh `fuse_restore` database, refuses to overwrite an existing one, restores the dump through stdin with `ON_ERROR_STOP=1`, and runs `prisma migrate deploy` against it; the existing `fuse` database is retained. If any database/migration/switch step fails, FUSE drops the newly created `fuse_restore` database when present. `switchConnection` preflights that `.env` is writable, optionally rewrites `DATABASE_URL` (including `export`/quoted forms and CRLF line endings) atomically, and still requires a manual web/worker restart to use the restored connection. Successful backup/restore/root mutations attempt to write their audit events; if a database step fails after files were swapped, FUSE records a best-effort `settings_backup_restore_failed` audit event with rollback status and any retained paths. Audit write failures are best-effort and do not roll back or hide an already completed mutation. Pre-restore trees and the existing `fuse` database are never deleted automatically. The UI surfaces retained pre-restore paths after a restore.

## Database and tests

Apply committed migrations with `pnpm db:deploy`. For schema development, use `pnpm db:migrate` and commit the generated migration.

Create the isolated integration-test and evaluation database inside the FUSE container:

```sh
docker compose --env-file .env -f infra/compose.yaml exec fuse-db psql -U fuse -d postgres -c 'CREATE DATABASE fuse_test OWNER fuse;'
DATABASE_URL_TEST="postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test" pnpm test:integration
DATABASE_URL_TEST="postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test" pnpm test:eval
```

Use the password and port from the ignored local `.env`; do not commit or print them. The test database must never point at the `fuse` development database. Evaluation tests are deterministic (fake model clients and fixed fixtures), clean up their own rows/temp directories, and do not require a live Ollama service.

Run project checks with:

```sh
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:eval
pnpm test:e2e
pnpm --filter @fuse/web build
```

## Port conflict

Edit `FUSE_DB_PORT` in `.env` to a free local port and update the port in `DATABASE_URL` to the same value. Restart the FUSE Compose service with `pnpm db:up`; verify with `pnpm setup:verify`. Do not change a database URL to another application's container.

## Wrong password

First back up data from the FUSE database. Regenerate `.env` only after recording the intended new password, then recreate only the `fuse-db` container so PostgreSQL receives that password. Preserve the `fuse_pgdata` volume when data must remain. Never stop, recreate, reset or remove the Brain-Bash container or its volume. If the FUSE volume was initialized with a different password, change the role password using an authenticated PostgreSQL session before restarting.

## Verify pgvector

```sh
docker compose --env-file .env -f infra/compose.yaml exec fuse-db psql -U fuse -d fuse -c "SELECT extname FROM pg_extension WHERE extname = 'vector';"
pnpm setup:verify
```

The migration enables `vector`; setup verification fails if it is missing.

## Phase status

- **Phase 0 — Foundation:** setup, service APIs/UI, docs and verification. Workspace initialization still requires approval in Setup. See `docs/phase-reports/phase-0.md`.
- **Phase 1 — Memory core:** implementation verified; assign an embedding model and run Reindex memory to populate the live index. See `docs/phase-reports/phase-1.md`.
- **Phase 2 — Conversation and agent:** durable runs, retrieval-backed context, tools, streaming, regeneration and extraction proposals. Phase 2 depends on Phase 1 memory services.
- **Phase 3 — Durable tasks:** queueing, steps, checkpoints, retries, pause/resume/cancel, restart recovery, approvals and the artifact sandbox. See `docs/phase-reports/phase-3.md`.
- **Phase 4 — Dreaming:** scheduled and manual consolidation, proposals, conflict detection, run inspection and guarded rollback. See `docs/phase-reports/phase-4.md`.
- **Phase 5 — Proactivity:** schedules, reminders, standing instructions, heartbeats, SystemEvent rules, notification dedupe/quiet hours and the Automation Center. See `docs/phase-reports/phase-5.md`. Native macOS notifications are opt-in via `FUSE_MACOS_NOTIFICATIONS=1` (in-app delivery remains the default and every native notification is also recorded in-app).
- **Phase 6 — Skills and MCP:** skill discovery/import/matching/usage, MCP authorisation/server/tool enablement, audit and web manager UI. See `docs/phase-reports/phase-6.md`.
- **Phase 7 — Product polish:** design tokens/themes, shared shell/navigation/command palette, chat history/deep links, model management, Settings/Command Center polish and accessibility. See `docs/phase-reports/phase-7.md`.
- **Phase 8 — Hardening and evaluation:** approved-root creation, system backup/restore with validation and retention, deterministic `pnpm test:eval` suite, optional launchd worker supervision and documentation. See `docs/phase-reports/phase-8.md`.

## Known limitations

- No `Project`/`ProjectUpdate` model or heartbeat stale-project checks; Phase 8 adds no Prisma migration.
- No new `MESSAGE`/`AGENT_RUN` system-event producers, per-schedule timezones, event retry/quarantine or occurrence pruning.
- No embeddings-based skill scoring, task-level skill selection or MCP progress streaming.
- No global `/events` SSE or additional API aliases beyond the documented contracts.
- Database restore always targets a fresh `fuse_restore` database; switching `.env` to it requires restarting the web and worker processes.
- The local Compose container fallback is only available when `DATABASE_URL` points at a loopback host on the configured `FUSE_DB_PORT`; remote database servers or other local ports require matching host PostgreSQL client tools.
- Audit events for successful backup/restore/root mutations are best-effort and do not roll back completed filesystem/database changes if audit storage becomes unavailable.
- The optional launchd agent supervises only the worker, does not start Docker or the web app, and pauses when the machine sleeps or is powered off.

If the chat sidebar reports conversations unavailable or `/api/v1/conversations` returns `503`, the web app is running but PostgreSQL is unreachable. Start Docker Desktop and run `pnpm db:up`, then check `pnpm db:deploy` and `GET /api/v1/status`.

The chat sidebar supports folder-style groups: each chat belongs to at most one group, and ungrouped chats remain under **Ungrouped**. Deleting a group moves its chats to **Ungrouped** in the same transaction and never deletes the chats. Chat and group deletion ask for confirmation before proceeding, and chats with an active run must be stopped before they can be deleted.
