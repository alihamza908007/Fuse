# FUSE

FUSE is a local-first personal AI workspace. Markdown files under `~/Desktop/Fuse-Memory/` are the canonical human-readable memory store. PostgreSQL with pgvector stores application state and rebuildable indexes; all inference goes through the configured local Ollama service.

## Requirements

- Node.js 22.12+, 24+, or 26+
- pnpm 10.28.1
- Docker Desktop with Compose
- Ollama running locally for model discovery and chat

## Quick start

```sh
pnpm setup
pnpm dev
```

Open `http://127.0.0.1:3210`. Setup creates the local `.env`, starts the dedicated `fuse-db` PostgreSQL container, applies migrations, and checks database/vector/Ollama availability. Ollama may be offline during setup; the web app then reports a degraded state and offers no model assignments.

See [the runbook](docs/runbook.md) for services, tests, database recovery and phase status. The phase roadmap is in [the design spec](docs/superpowers/specs/2026-12-07-fuse-design.md).
