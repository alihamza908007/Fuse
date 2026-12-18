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

## Database and tests

Apply committed migrations with `pnpm db:deploy`. For schema development, use `pnpm db:migrate` and commit the generated migration.

Create the isolated integration-test database inside the FUSE container:

```sh
docker compose --env-file .env -f infra/compose.yaml exec fuse-db psql -U fuse -d postgres -c 'CREATE DATABASE fuse_test OWNER fuse;'
DATABASE_URL_TEST="postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test" pnpm test:integration
```

Use the password and port from the ignored local `.env`; do not commit or print them. The test database must never point at the `fuse` development database.

Run project checks with:

```sh
pnpm typecheck
pnpm test
pnpm test:integration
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
- **Phase 6 — Skills and MCP:** skill discovery/import/matching/usage, MCP authorisation/server/tool enablement, audit and web manager UI. See `docs/phase-reports/phase-6.md`. Product polish (Phase 7) and hardening/evaluation (Phase 8) remain later roadmap phases.

If the chat sidebar reports conversations unavailable or `/api/v1/conversations` returns `503`, the web app is running but PostgreSQL is unreachable. Start Docker Desktop and run `pnpm db:up`, then check `pnpm db:deploy` and `GET /api/v1/status`.
