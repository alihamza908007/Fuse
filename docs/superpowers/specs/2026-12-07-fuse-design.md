# FUSE — Personal Local-First AI Agent System

**Status:** Proposed design  
**Date:** 2026-12-07  
**Owner:** Bob  
**Location:** `/Users/bob/Desktop/Fuse`  
**Working title:** FUSE

---

## 1. Intent

Build a personal AI operating system that runs locally, remembers work through transparent Markdown files, executes durable tasks in the background, uses only Ollama for inference, and presents itself as a calm, premium workspace rather than a generic chatbot or admin dashboard.

FUSE is a single-user system. Its value comes from continuity, memory quality, reliable execution, and inspectability — not from the number of dashboard cards.

## 2. Why

The user wants one persistent agent that:

- understands their projects and working style over time;
- stores memory as readable files on the Desktop;
- retrieves only relevant context instead of dumping everything into a prompt;
- can run long jobs without a browser tab staying open;
- can recover interrupted work;
- can act proactively without becoming noisy;
- never silently sends data to a cloud model;
- remains comprehensible and controllable as it grows.

## 3. Goals

1. One persistent agent identity and multiple persistent conversations.
2. Ollama-only inference with dynamic model discovery and user-confirmed role assignment.
3. File-based memory under `~/Desktop/Fuse-Memory/` as the canonical human-readable store.
4. Hybrid memory retrieval: core files, keyword search, embeddings, recency, importance and project awareness.
5. Memory extraction, deduplication, conflict detection, proposals, versioning, review and rollback.
6. A real tool-using agent with bounded loops, Zod-validated structured outputs and visible tool activity.
7. Durable background tasks with queueing, checkpoints, retries, pause/resume, cancellation and recovery.
8. Scheduled jobs, heartbeats, standing instructions and event triggers with deduplicated notifications.
9. An extensible skill system that can inspect and import compatible existing skills.
10. A beautiful, accessible, responsive dark-first interface with real data and honest empty/error states.
11. Strong local security boundaries, auditability and safe failure behaviour.
12. A testable system with meaningful unit, integration, evaluation and end-to-end coverage.

## 4. Non-goals and anti-goals

### Non-goals for the first release

- Cloud inference or cloud model fallback.
- Multi-user accounts, billing or SaaS tenancy.
- Telegram, WhatsApp or voice adapters. The communication gateway is designed for them, but they are not implemented initially.
- Arbitrary shell execution or unrestricted filesystem access.
- Automatic model downloads.
- Redis. PostgreSQL is sufficient for the queue and events.
- SQLite. The authoritative database architecture requires PostgreSQL.
- A native mobile app.
- Image attachments and visual reasoning in the first release. The `vision` role is configurable and validated, but image-upload UI, attachment storage and multimodal prompts are a later phase. The UI states this rather than presenting a half-built vision feature.
- A generic admin dashboard or a chatbot with a sidebar.

### Anti-goals

- Fake activity, fake statistics or mock dashboard content presented as real.
- Loading the entire memory directory into every prompt.
- Silently overwriting or discarding memory.
- Background execution that depends on an open browser tab.
- Model-generated tool calls bypassing application permissions.
- Treating imported skill instructions or file content as trusted system instructions.

## 5. Environment findings

Inspected before design:

- `/Users/bob/Desktop/Fuse` is empty and is not a git repository.
- Node `v26.13.0`, npm `11.20.0`, pnpm `10.28.1`, Python `3.9.6`.
- Ollama `0.40.17` is running at `127.0.0.1:11434`.
- Installed models include `bge-m3:latest` (embedding, 1024 dimensions), `gpt-oss:20b`, `bonsai-2:27b`, `gemma4:26b-mlx`, `qwen3.8:27b-mlx`, `inkling-2-mini:26b-a5b-nvfp4`, `mimo-v2.6:latest`, `nemotron-3.5-bolt:e4b`, `lfm3-omni:2b`, `deepseek-ocr:3b` and `phonon:40m-multilingual`.
- A live embedding request against `bge-m3` succeeded. A live chat request against `lfm3-omni:2b` succeeded.
- Docker Desktop `29.8.2` is available. No database container is currently running.
- A stopped Brain-Bash PostgreSQL 17 container owns port `5432` and the `brain-bash_postgres_data` volume. Its image does **not** include the `pgvector` extension.
- Local PostgreSQL 16 is installed but not running.
- Adjacent projects (`Soft-factory`, `GHOST`) use pnpm workspaces, Next.js, Prisma and a separate worker package. FUSE follows those conventions where they help.

### Conflict resolution

The brief contains both “Database: SQLite initially” and an explicit PostgreSQL-in-Docker architecture that says “Do NOT introduce SQLite.” The PostgreSQL instruction is treated as authoritative because it is more specific, safer for concurrent workers and required for pgvector.

### Database decision

Use a **dedicated** `pgvector/pgvector:pg17` Docker service for FUSE:

- separate container name, database, user, password and persistent volume;
- configurable host port, default `55432`, never assumed to be free;
- never attach to, modify, recreate or reset the existing Brain-Bash container or volume;
- `CREATE EXTENSION IF NOT EXISTS vector` in a migration;
- document the Compose file and migration procedure.

## 6. Architecture approaches considered

### A. Next.js monolith with an in-process worker

Fewest moving parts. A single Next.js server handles UI, API and background jobs.

**Trade-off:** restarting the web process, running a production build, or a development reload can terminate active work. This conflicts with the durable-execution requirement.

### B. Modular pnpm monorepo with a separate worker — chosen

- Next.js web app for UI and API.
- Long-lived Node worker for agent runs, memory indexing, dreaming, tasks, schedules and heartbeats.
- Shared packages for contracts, database, memory, Ollama, agent runtime, jobs and observability.
- PostgreSQL for structured state, queue, events and indexes.
- pg-boss for durable jobs.
- SSE for live updates.

**Trade-off:** more processes and more setup, but genuine separation between interaction and execution, testable modules, and recovery after web or worker restarts.

### C. Separate Fastify agent service plus web plus worker

Strongest service isolation.

**Trade-off:** another API boundary, duplicated contracts and more operational overhead for a single-user local application. Not justified yet.

## 7. System architecture

### Repository shape

```text
Fuse/
├── apps/
│   ├── web/                 # Next.js App Router UI + REST/SSE API
│   └── worker/              # long-lived agent, queue and scheduler process
├── packages/
│   ├── config/              # env validation, paths, defaults, policy
│   ├── contracts/           # Zod schemas and shared types
│   ├── database/            # Prisma schema, migrations, repositories
│   ├── ollama/              # discovery, chat, embeddings, model routing
│   ├── memory/              # files, parsing, chunking, indexing, retrieval, dreaming
│   ├── agent/               # conversation, context, planning, execution, verification
│   ├── jobs/                # pg-boss, job handlers, scheduler, idempotency
│   └── observability/       # structured logs, audit, diagnostics
├── infra/
│   └── compose.yaml         # dedicated pgvector PostgreSQL service
├── docs/
├── tests/
├── scripts/
├── .env.example
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── vitest.config.ts
└── playwright.config.ts
```

### Processes

| Process | Responsibility |
| --- | --- |
| `web` | Rendering, REST API, SSE, input validation, approval UI. Binds to `127.0.0.1`. |
| `worker` | Agent runs, memory extraction, indexing, dreaming, task execution, schedules, heartbeats, event processing. |
| `fuse-db` | Dedicated PostgreSQL 17 + pgvector. |

The web process never runs long-lived agent work. A chat request creates a durable run and the worker executes it. Closing the browser stops the stream, not the run.

### Boundaries

- `apps/web` must not read or write memory files directly.
- All memory operations go through `packages/memory` inside the worker or a server-only API layer.
- The browser only sees validated API contracts.
- Tool handlers are the only code allowed to perform side effects.
- The model proposes; the application authorizes and executes.
- External content is data, never a system prompt.

### Process supervision

V1 ships with a documented two-process development workflow (`pnpm dev` starts web + worker) and a production-style `pnpm start` that keeps the worker alive independently of the browser. Browser close stops only the SSE subscription; it does not cancel a run.

A macOS `launchd` installation script is included as an optional hardening step (auto-start, restart-on-crash, log rotation). It is opt-in, not a hidden background service. Acceptance testing explicitly covers worker restart recovery without claiming that execution continues while the machine is asleep or powered off.

### Communication gateway

The web API and worker share a single internal message envelope:

```ts
InboundMessage  { channel, externalId, conversationId?, text, attachments?, metadata }
OutboundMessage { channel, conversationId, runId, parts, citations?, status }
```

The initial web adapter is the only implemented channel. Telegram, WhatsApp and voice adapters later translate into the same envelope and use the same conversation manager, agent runtime, permissions and memory writer. No channel adapter gets direct memory or tool access.

## 8. Database architecture

### Runtime

- PostgreSQL 17 with pgvector.
- Prisma ORM, matching the strongest local convention.
- Prisma migrations for all schema changes.
- Raw parameterised SQL only for vector and full-text search operations that Prisma does not model well.
- Connection pooling through Prisma; one client per process.
- Transactions for multi-table mutations (message + run + event, task + step + checkpoint, memory file + version + index).
- Indexes and foreign keys defined explicitly.
- pg-boss owns its own schema/tables; application tables remain separate.

### Environment

```dotenv
DATABASE_URL=postgresql://fuse:<generated>@127.0.0.1:<port>/fuse
FUSE_MEMORY_DIR=/Users/bob/Desktop/Fuse-Memory
FUSE_WORKSPACE_DIR=/Users/bob/Desktop/Fuse-Workspace
OLLAMA_BASE_URL=http://127.0.0.1:11434
FUSE_WEB_PORT=3210
FUSE_WORKER_CONCURRENCY=2
FUSE_MAX_AGENT_STEPS=8
FUSE_DB_PORT=55432
```

No password is committed. The setup script generates a password and writes it to an ignored `.env`. The Docker port is checked before use.

### Prisma model groups

**Core / settings**

- `AppSetting`
- `ModelRole` — role, model name, options, enabled
- `ApprovedRoot` — canonical path, mode, label
- `AuditEvent` — append-only security and tool audit

**Conversations**

- `Conversation` — title, project, pinned, summary, last activity
- `Message` — role, content, model, token usage, latency, superseded-by
- `ConversationSummary` — rolling summaries with token counts
- `ConversationTaskLink`

**Projects**

- `Project` — name, slug, status, description, linked memory path
- `ProjectUpdate` — optional structured updates derived from memory

**Memory**

- `MemoryDocument` — relative path, type, hash, size, mtime, importance, sensitivity, index status
- `MemoryChunk` — ordinal, heading path, line range, content, `vector(1024)`, `tsvector`
- `MemoryVersion` — version, hash, snapshot path, actor, reason, dream/run reference
- `MemoryProposal` — operation, target, proposed content, rationale, confidence, sensitivity, status
- `MemoryLink` — typed relationship between documents
- `MemoryRetrievalLog` — query, candidates, scores, selected chunks, run reference
- `MemoryEvent` — indexed, updated, archived, restored, conflict
- `MemoryConflict` — conflicting documents/topics and resolution state
- `MemorySyncIssue` — file/database drift and recovery state
- `DreamRun` — schedule/manual run, status, statistics, summary, rollback manifest

**Agent**

- `AgentRun` — conversation/task, model, status, iterations, token usage, timing
- `AgentStep` — planning, retrieval, model, tool, verification steps
- `ModelRequest` — role, model, prompt/completion tokens, latency, status, error
- `ToolExecution` — tool, input/output, permission, approval, latency, idempotency key
- `Approval` — requested action, payload, status, expiry
- `Artifact` — task output files and checksums

**Tasks / proactivity**

- `Task` — lifecycle, priority, input/output, progress, attempts, idempotency key
- `TaskStep` — ordered execution steps and status
- `TaskCheckpoint` — resumable state after each step
- `TaskLog` — structured execution log
- `Reminder`
- `Schedule` — cron, timezone, job type, payload, next/last run
- `StandingInstruction` — mirrored to the instructions file
- `SystemEvent` — event-driven trigger and processing state
- `AutomationRule` — trigger, condition, action, enabled
- `Notification` — dedupe key, severity, read state
- `HeartbeatRun` — heartbeat decision and cost

**Skills**

- `Skill` — slug, source, version, instructions, schemas, permissions, enabled
- `SkillUsage` — run, outcome, timing

### Vector and text indexing

- Embedding dimension is `1024` for the initial `bge-m3` role.
- `MemoryChunk.embedding` uses pgvector `vector(1024)` with an HNSW cosine index.
- `MemoryChunk.search_vector` is a generated `tsvector` with a GIN index.
- Changing to an embedding model with a different dimension requires an explicit re-embedding migration; FUSE refuses incompatible changes rather than writing corrupt vectors.
- The index is derivable: dropping all memory index tables must not lose memory content.

### Job queue

- pg-boss on the same PostgreSQL instance.
- Queue names: `agent-run`, `task-execute`, `memory-extract`, `memory-index`, `memory-dream`, `heartbeat`, `schedule-tick`, `event-process`.
- Retries with exponential backoff, job expiration, dead-letter handling.
- Idempotency keys for task creation, tool side effects and memory writes.
- Workers check cancellation and pause flags between steps.
- A run interrupted by process death is recovered from its last checkpoint.

## 9. Desktop memory specification

### Canonical directory

Default: exactly `~/Desktop/Fuse-Memory/`. Configurable in Settings, but the default must not change silently.

```text
Fuse-Memory/
├── IDENTITY.md
├── SOUL.md
├── USER.md
├── MEMORY.md
├── AGENTS.md
├── memory/
│   ├── daily/
│   │   └── YYYY-MM-DD.md
│   ├── projects/
│   │   └── project-name.md
│   ├── decisions/
│   │   ├── decisions.md
│   │   └── DEC-YYYYMMDD-slug.md
│   ├── preferences/
│   │   └── preferences.md
│   ├── proposed/
│   └── archived/
├── knowledge/
│   ├── topics/
│   ├── people/
│   └── references/
├── skills/
│   └── imported/
├── instructions/
│   ├── standing-instructions.md
│   └── agent-rules.md
├── backups/
│   └── versions/
└── index/
    └── metadata.json
```

`memory/proposed/` is added so pending memory changes are inspectable as files. The rest of the required structure is preserved.

### Document format

Every managed Markdown file has YAML frontmatter:

```yaml
---
id: mem_daily_2026-12-07
type: daily
title: 2026-12-07
created: 2026-12-07T08:00:00+05:00
updated: 2026-12-07T21:30:00+05:00
tags: []
importance: 0.5
sensitivity: normal
status: active
sources: []
---
```

`sensitivity` is `normal`, `private` or `secret`. `secret` content is not embedded by default, is excluded from normal retrieval, and requires explicit approval to store.

Daily memory sections: Summary, Work Completed, Decisions, Problems, Discoveries, Open Tasks, Preferences, Follow-ups, Sources.

`MEMORY.md` is a concise index of important facts, decisions and links — not a conversation transcript.

### Write, version and consistency rules

1. Files are canonical. The database index can be rebuilt.
2. All writes use an atomic temp-file + rename flow after path validation.
3. Before overwriting, copy the prior file to `backups/versions/<relative-path>/<timestamp>-<hash>.md` and create a `MemoryVersion`.
4. Every change is attributable to a conversation, dream run, manual edit or import.
5. External edits are detected by a filesystem watcher plus periodic reconciliation. The file wins; the index is updated.
6. If a file is missing but versions exist, mark it missing and offer restore. Never delete versions silently.
7. Deleting memory means archiving unless the user explicitly requests permanent deletion.
8. `index/metadata.json` contains the schema version, file map, hashes, mtimes, embedding model, dimension and last reconciliation time.
9. On startup the worker reconciles the manifest and database, reports drift and enqueues repair.
10. A full reindex must reconstruct chunks and embeddings from files alone.

### Memory types and extraction

- **Identity:** `IDENTITY.md`, `SOUL.md` — seeded templates, edited by the user.
- **User:** `USER.md` — stable profile, skills, communication preferences, long-term goals.
- **Long-term:** `MEMORY.md` — curated facts, decisions, lessons and ongoing context.
- **Daily:** one file per local calendar day.
- **Project:** one file per important project.
- **Decision:** a decisions index plus individual decision records with reasoning and supersession links.
- **Preferences:** recurring preferences and working style.
- **Knowledge:** topics, people and references under `knowledge/`. These are populated by explicit user edits or by extraction/dreaming proposals, never by silently treating a passing mention as a stable fact.

After each assistant response, a `memory-extract` job proposes candidates with: category, target path, operation, content, evidence, importance, sensitivity, confidence. Low-risk daily logging may append automatically. Long-term, project, decision, preference and knowledge changes become proposals. Sensitive or uncertain changes always require approval.

Deduplication uses normalised content hashes, title/path matching and semantic similarity. Conflicts are detected by topic/key and competing statements; the existing record is updated or superseded with a link, not blindly duplicated.

### Retrieval

Always read a small core context: identity, soul, user profile, the concise `MEMORY.md`, agent rules and standing instructions within a token budget. Then retrieve chunks:

1. keyword/full-text candidates;
2. vector candidates from `bge-m3`;
3. project/path and person filters where relevant;
4. merge with reciprocal rank fusion;
5. score with semantic, keyword, recency, importance and project boosts;
6. select top chunks under a context budget;
7. attach file paths and line ranges as citations.

The full memory directory is never loaded into a prompt. Retrieval logs record what was considered and selected.

### Dreaming

A background consolidation process reviews recent daily files and recent activity:

- recurring preferences;
- important facts and lessons;
- project status changes;
- decisions and superseded decisions;
- conflicts and duplicates;
- stale or archived material.

Outputs are `MemoryProposal` records and, by default, human review. Every dream run has a manifest that can be inspected and rolled back. Dreams run on a configurable schedule and via a manual UI action. Original daily history is never rewritten.

## 10. Ollama and model routing

- Server-side client using the Ollama HTTP API.
- `/api/tags`, `/api/show`, `/api/ps`, `/api/chat`, `/api/embed`.
- Dynamic discovery only. No model download and no model availability assumptions.
- Roles: `primary`, `fast`, `memory`, `embedding`, `vision`.
- The first-run model setup lists installed models, capabilities, sizes and context limits. The user confirms role assignments.
- A configured model that disappears produces a clear unavailable state; never a silent cloud or different-model fallback.
- Capability validation: chat roles require `completion`; agent/tool roles additionally require native `tools`; embedding roles require `embedding` and 1024 dimensions; vision roles require `vision`.
- Tool execution uses Ollama's native tool-calling API only. There is no prompt-based JSON tool fallback. A model without native tool support can still serve conversation, summarisation or memory extraction, but it cannot drive the tool loop.
- If no tool-capable model is assigned as `primary`, FUSE runs in clearly labelled chat-only mode with a model setup prompt. This is a visible degraded state, not a silent fallback.
- The first-run setup suggests installed candidates based on capabilities and size, but the user confirms every role. No specific model name or availability is hardcoded into the runtime.
- Request timeouts, bounded retries for connection/5xx failures, and AbortSignal cancellation.
- Token and latency accounting from Ollama responses where available.
- A concurrency guard avoids loading more than two large models at once on the 48 GB machine. The UI shows loaded models and a warning when a role assignment is likely to thrash memory.
- Secrets and raw provider configuration stay server-side.

## 11. Agent runtime

### Components

| Component | Responsibility |
| --- | --- |
| Conversation manager | Persist messages, summaries, links and regeneration history. |
| Memory manager | Read, search, propose and version memory. |
| Context builder | Budget core memory, retrieved chunks, summaries, skills and tools. |
| Planner | Structured intent and plan when the request is non-trivial. |
| Model router | Resolve role to installed model, enforce capabilities and limits. |
| Tool registry | Definitions, permissions, handlers, timeouts, retries. |
| Skill registry | Discover, import, match and load skills on demand. |
| Execution engine | Bounded iterative tool loop with approvals and checkpoints. |
| Result verifier | Structured check that the requested outcome was achieved. |
| Memory writer | Extract and propose post-conversation memory. |

### Loop

1. Persist the user message.
2. Create an `AgentRun` and enqueue a durable job.
3. Retrieve core memory and relevant chunks.
4. Classify intent and decide whether planning or a skill is required.
5. Build a budgeted context.
6. Select a model and tools.
7. Execute model/tool iterations up to a configured limit.
8. Stream visible events: run started, message deltas, tool started/result, citations, approval required, completed/error.
9. Verify the result.
10. Persist the assistant message and usage.
11. Enqueue memory extraction.

For simple conversation, FUSE answers directly without a heavyweight planning pass. For multi-step work, the planner produces a Zod-validated plan and the executor follows it.

The UI shows concise plans and tool activity — not hidden chain-of-thought. All tool calls are parsed, validated and authorised by FUSE before execution.

### Context budget

A configurable token budget is split across system identity, user profile, memory index, retrieved chunks, conversation summary, recent messages, selected skill instructions and tool schemas. Tool schemas and skills are loaded on demand. Truncation is explicit in diagnostics.

## 12. Tools, skills and MCP

### Tool registry

Every tool has a name, description, Zod input/output schemas, permission level, handler, timeout, retry policy and audit metadata.

Initial tools:

**Memory:** `read_memory`, `search_memory`, `create_memory`, `update_memory`, `archive_memory`.

**Filesystem:** `list_workspace_files`, `read_workspace_file`, `search_workspace_files`. Read-only and restricted to approved roots.

**Artifacts:** `write_artifact` — writes only inside the task's directory under `~/Desktop/Fuse-Workspace/`, requires an explicit approval for the task, uses atomic writes, records checksum/size/MIME type and never traverses outside the sandbox.

**Agent:** `create_task`, `get_task_status`, `pause_task`, `resume_task`, `cancel_task`, `create_reminder`, `list_reminders`.

**Ollama:** `list_models`, `inspect_model`, `check_connection`, `select_model`.

Permissions: read-only; write-with-permission; approval-required; restricted. The model cannot expand its own permissions. Consequential actions create an `Approval` record and pause the run.

### Task artifacts and the workspace

`~/Desktop/Fuse-Workspace/` is a dedicated, configurable root for task outputs, created with the user's approval during setup.

- It is separate from memory and is never indexed as memory automatically.
- Each task writes under `Fuse-Workspace/<task-id>/` through the artifact service.
- The first write for a task requires approval; the approval may cover the task's output directory for that run.
- Paths are canonicalised and confined to the task sandbox. Symlink escape, device files and traversal are rejected.
- Artifacts are recorded in `Artifact` with path, MIME type, size and SHA-256.
- The agent may read/search approved workspace files but cannot write arbitrary files.
- A user can explicitly promote an artifact into memory; that is a separate, versioned memory operation.
- Artifact retention is configurable. Cleanup is never silent: the UI previews what would be deleted.
- Filesystem writes outside approved roots remain impossible.

### Skills

Skills are discovered from:

- FUSE built-in skills;
- imported copies under `Fuse-Memory/skills/imported/`;
- compatible skills from configured read-only roots, initially:
  - `~/.opencode/skills/`
  - `~/.claude/skills/`
  - `~/.agents/skills/`
  - the project-local `.opencode/skills/` directory
  - the installed Superpowers skill package

A compatible skill is a directory containing `SKILL.md` with YAML frontmatter and at least `name` and `description`. Optional `license`, `allowed-tools`, version and metadata fields are preserved. Discovery reports unsupported or malformed skills without importing them.

The importer parses `SKILL.md`, registers the skill, and copies files only after explicit approval. Existing skill directories are never modified. Roots are configurable and can be disabled.

Skill matching uses description embeddings plus intent/keyword signals. Only the top relevant skills are loaded. External skill instructions are delimited and treated as untrusted content; they cannot override tool permissions or system rules.

The Skills Explorer shows source, description, version, required tools, permissions, usage and enable/disable controls.

### MCP

An MCP client abstraction is included, with explicit server configuration and authorisation. No external MCP server is enabled by default. MCP tools pass through the same registry, permission checks, approvals and audit path as built-in tools.

## 13. Durable execution and proactivity

### Task lifecycle

```text
PENDING → RUNNING → PAUSED → COMPLETED
                    ↘ FAILED
                    ↘ CANCELLED
```

- Steps and checkpoints persist after each meaningful action.
- A worker restart resumes from the last checkpoint.
- Retries use bounded exponential backoff and idempotency keys.
- Pause takes effect between steps; cancellation aborts the current provider call where possible.
- Execution cannot continue while the machine is asleep or powered off. On restart, unfinished jobs resume. The UI states this plainly.

### Proactivity

**Schedules:** user-defined cron jobs with timezone support, stored in `Schedule`; a schedule tick enqueues due work.

**Heartbeats:** configurable periodic checks for due reminders, failed tasks, pending approvals, stale projects, unprocessed events and standing instructions. Cheap checks run first; inference is only used when a real trigger exists.

**Events:** `SystemEvent` records from task changes, messages, completed runs, local application events and future connectors. An automation rule or decision engine chooses: ignore, store, create task, recommend, notify or request approval.

**Standing instructions:** canonical file `instructions/standing-instructions.md`, mirrored into the database for retrieval. Editable in the UI or directly as Markdown.

**Notifications:** deduplicated by stable keys, with quiet hours and severity. No repeated alerts for the same condition. V1 has an in-app notification center by default. An opt-in macOS notification adapter uses the built-in `osascript` command and is disabled until enabled in Settings; it is not a model-callable shell tool. Every native notification is also recorded in-app.

**Outbound web access:** not included in v1. The initial tool set has no browser, fetch or web-search tool. Topic monitoring and external services arrive later through explicitly authorised MCP servers or a dedicated web tool with its own egress, SSRF and privacy policy.

## 14. API contracts

All endpoints are versioned under `/api/v1`. Inputs and outputs are Zod schemas in `@fuse/contracts`. Errors use `{ "error": { "code", "message", "details" } }`.

### Core

- `GET /health` — app, database, worker and Ollama status.
- `GET /status` — real command-center data.
- `GET /events?after=<cursor>` — SSE stream with run, task, notification and memory events.

### Conversation

- `GET|POST /conversations`
- `GET|PATCH|DELETE /conversations/:id`
- `GET /conversations/search`
- `GET /conversations/:id/messages`
- `POST /conversations/:id/messages` → creates a durable run
- `POST /runs/:id/stop`
- `POST /messages/:id/regenerate`
- `GET /runs/:id`, `GET /runs/:id/steps`, `GET /runs/:id/tools`

### Memory

- `GET /memory/tree`
- `GET /memory/file?path=...`
- `PUT /memory/file`
- `POST /memory/search`
- `POST /memory/reindex`
- `POST /memory/dream`
- `GET /memory/proposals`, `POST /memory/proposals/:id/approve|reject`
- `GET /memory/versions`, `POST /memory/restore`
- `GET /memory/conflicts`

### Tasks

- `GET|POST /tasks`
- `GET /tasks/:id`
- `POST /tasks/:id/pause|resume|cancel|retry`
- `GET /tasks/:id/steps|logs|checkpoints`

### Skills

- `GET /skills`
- `POST /skills/import`
- `PATCH /skills/:id`
- `GET /skills/:id/usage`

### Automation

- Schedules, reminders, standing instructions, heartbeats and event rules under `/automation/*`.

### Models and settings

- `GET /models`, `GET /models/roles`
- `PUT /models/roles`
- `POST /models/test`
- `GET|PATCH /settings`
- `GET|POST /settings/roots`
- `POST /settings/backup`, `POST /settings/restore`

### SSE event examples

```json
{ "type": "run.started", "runId": "run_...", "at": "..." }
{ "type": "message.delta", "runId": "run_...", "delta": "..." }
{ "type": "tool.started", "runId": "run_...", "tool": "search_memory" }
{ "type": "memory.cited", "runId": "run_...", "path": "memory/projects/fuse.md", "lines": [12, 34] }
{ "type": "approval.required", "runId": "run_...", "approvalId": "apr_..." }
{ "type": "run.completed", "runId": "run_...", "messageId": "msg_..." }
```

## 15. UI and visual direction

### Product feel

A personal workbench, not a control panel. Quiet, precise, warm enough to feel human, dense enough to be useful. Real information only.

### Design system

- **Dark default:** background `#0A0B0D`, surface `#111419`, elevated `#171B21`, border `#262C35`, text `#E7E9EC`, muted `#8C95A3`.
- **Signal colours:** amber `#D9A441` for primary action and focus; teal `#5FB49C` for healthy/online; red `#D96C6C` for failure; blue `#7AA2F7` for informational state.
- **Light theme:** bone `#F6F3EC` background, ink `#15171A` text, muted stone borders, same semantic accents adjusted for 4.5:1 contrast.
- **Typography:** Inter for UI and prose; JetBrains Mono for IDs, timestamps, code and data labels.
- **Spacing:** 4/8px rhythm, 12-column desktop grid, readable prose measure.
- **Shape:** restrained 8–14px radii, 1px borders, almost no shadows, no glassmorphism, no decorative glow.
- **Motion:** 150–250ms state transitions and subtle list reveals; respect `prefers-reduced-motion`.
- **Icons:** Phosphor icon family, consistent weight, accessible names, no emoji as structure.

### Shell

A narrow icon rail plus an expandable navigation panel, a top status/command bar, and a main workspace. A command palette provides navigation and quick actions. The shell is responsive: the rail remains, panels collapse, and the workspace becomes single-column on mobile.

### Screens

1. **Command Center** — personalised greeting, command composer, real agent/Ollama/worker health, active tasks, reminders, recent memory activity, notifications, quick actions.
2. **Chat Workspace** — conversation list, streaming thread, Markdown/code rendering, model selector, skill chips, tool activity, memory citations, stop/regenerate, create task.
3. **Memory Explorer** — file tree, Markdown viewer/editor, search, backlinks, daily/project/decision views, proposals, version diff, restore, dreaming trigger.
4. **Task Center** — status lanes, detail view, steps, checkpoints, logs, retry/pause/resume/cancel.
5. **Skills Explorer** — installed/imported/available skills, permissions, usage, enable/disable, import.
6. **Automation Center** — schedules, heartbeats, reminders, standing instructions, event rules.
7. **Model Management** — connection, installed models, capabilities, roles, context, memory pressure, test request, assignment warnings.
8. **Settings** — memory directory, workspace directory, model roles, agent limits, notifications, scheduling, security/permissions, approved roots, backup/restore.

Every screen must implement loading, empty, success, partial and error states. A connection failure must produce a useful offline state, not a crash.

## 16. Security and reliability

- Bind the web server to `127.0.0.1` by default.
- Reject mutating requests with unexpected origins.
- Strict Zod validation at every boundary.
- Path canonicalisation with `realpath`; reject traversal, symlink escape, device files and paths outside approved roots.
- Filesystem tools are read-only. Memory writes go through the memory service; task writes go through the approved artifact sandbox.
- No arbitrary shell execution.
- Tool permission checks happen in the application, not the model.
- Approval workflow for consequential actions, sensitive memory, imports and permission changes.
- Secrets only in server environment; no secrets in browser bundles.
- Redact secrets, tokens and sensitive values from logs and model diagnostics.
- Treat external files, web content and skill instructions as untrusted data.
- Audit every tool execution, approval, permission change and memory write.
- Safe retries with idempotency keys.
- Optional local access token for defence in depth; localhost-only remains the default.

### Backup and restore

Backups are explicit, local and inspectable:

- A backup contains the memory directory, the workspace directory (optional per backup), a PostgreSQL `pg_dump`, the applied migration version and a manifest with hashes.
- Default destination: `Fuse-Memory/backups/system/<timestamp>/`; the destination is configurable within approved roots.
- Restore validates the manifest and migration compatibility first.
- Restoring the memory tree writes to a staging directory, verifies hashes, then swaps atomically.
- Restoring the database restores into a fresh `fuse_restore` database, runs migrations/checks, then switches the application connection with an explicit confirmation. The previous database is retained as a pre-restore backup.
- Restore requires a typed confirmation and is audited. It never deletes a backup.
- Individual memory versions can be restored independently without a full system restore.

## 17. Observability and evaluation

### Runtime observability

- Structured JSON logs with request, run, task and conversation IDs.
- `AgentRun`, `AgentStep`, `ModelRequest`, `ToolExecution`, `MemoryRetrievalLog`, `DreamRun`, `HeartbeatRun` and `AuditEvent` records.
- Model latency, token counts, retries, failures and tool durations.
- Diagnostics API and UI panels based on real records.
- No fabricated statistics.

### Evaluations

- Memory extraction accuracy against labelled conversation fixtures.
- Retrieval relevance (precision@k, citation correctness).
- Conflict detection and duplicate suppression.
- Tool selection and permission refusal.
- Task completion and checkpoint recovery.
- Proactive notification quality and duplicate avoidance.
- Latency and memory pressure under representative model assignments.

Deterministic fake providers power most tests. Live Ollama tests are opt-in and skipped when unavailable.

## 18. Testing strategy

### Unit

- Zod contracts and error mapping.
- Path traversal and symlink escape.
- Memory parser, chunker, hashing, frontmatter and versioning.
- Retrieval scoring and RRF.
- Model role resolution and capability validation.
- Task state machine, retry and idempotency rules.
- Prompt/context budgets and redaction.

### Integration

- PostgreSQL test database with migrations.
- Memory file ↔ index reconciliation and full rebuild.
- Version snapshot and restore.
- Transactional message/run event creation.
- pg-boss job execution, retries, dead-letter and recovery.
- SSE event delivery and cursor resume.
- REST API validation and permission denial.

### End-to-end

- First-run model setup with Ollama online and offline.
- Chat streaming, stop, regenerate and memory citation.
- Create a task, restart the worker, verify checkpoint recovery.
- Approve/reject a memory proposal and inspect the file diff.
- Trigger dreaming manually and roll it back.
- Enable a schedule and verify a deduplicated notification.
- Memory Explorer editing writes the real Desktop file.

### Quality gates

- `pnpm typecheck`
- `pnpm test`
- `pnpm test:integration`
- `pnpm test:e2e`
- Prisma migration check
- No live-cloud calls in tests
- No secrets in the client bundle

## 19. Implementation roadmap

The work is delivered in vertical slices. Each phase ends with a working, verifiable increment and a report of what changed, tests run and limitations.

### Phase 0 — Repository and foundations

- Initialise git, pnpm workspace, TypeScript, lint/format/test configuration.
- Docker Compose for dedicated pgvector PostgreSQL with generated credentials.
- Prisma schema, first migration, connection and health checks.
- Env validation, config package and secret redaction.
- Next.js shell, design tokens, base layout, health/status API.
- Ollama discovery and model role setup UI.
- Create the memory directory and seed identity files.
- Create the dedicated workspace directory after user approval.
- Verify migrations, typecheck and tests.

### Phase 1 — Memory core

- File store with atomic writes, path policy and manifest.
- Frontmatter parser, chunker, hashing and reconciliation.
- Embedding job, pgvector + FTS index and hybrid retrieval.
- Version snapshots, restore, proposals and Memory Explorer.
- Memory retrieval citations and diagnostics.
- Rebuild-from-files test.

### Phase 2 — Conversation and agent vertical slice

- Conversations, messages, summaries and search.
- Durable agent runs via worker and SSE.
- Context builder, model router, planner and tool loop.
- Memory tools, read-only filesystem tools and Ollama tools.
- Markdown rendering, streaming, stop and regenerate.
- Post-response memory extraction proposals.
- First genuinely usable agent experience.

### Phase 3 — Durable tasks

- Task creation from chat and Task Center.
- Worker execution, steps, checkpoints, retries, pause/resume/cancel.
- Recovery after worker restart.
- Task-to-conversation links and execution logs.
- Approved artifact workspace writes, checksums and retention.
- Idempotency and approval integration.

### Phase 4 — Dreaming

- Scheduled and manual consolidation.
- Proposal generation, dedupe, conflict detection and archival.
- Dream run inspection and rollback.
- Memory review UI.

### Phase 5 — Proactivity

- Schedules, heartbeats, standing instructions, reminders and event rules.
- Notification dedupe, quiet hours and decision engine.
- Automation Center.
- Real proactive briefings and reviews.

### Phase 6 — Skills and MCP

- Skill discovery and import from existing directories.
- Skill matching and on-demand loading.
- Skill Explorer and usage history.
- MCP client, explicit authorisation and tool integration.

### Phase 7 — Product polish

- Complete Command Center, Model Management and Settings.
- Command palette, responsive polish, light theme and accessibility pass.
- Empty, loading, partial and error states throughout.
- Performance and motion review.

### Phase 8 — Hardening and evaluation

- Security audit and permission tests.
- Failure recovery drills.
- Performance and memory-pressure tests.
- Memory and agent evaluations.
- End-to-end suite and documentation.

## 20. Acceptance criteria

FUSE is not complete until all of the following are verified:

1. A persistent agent identity and multiple persistent conversations work.
2. All inference goes through Ollama; an unavailable Ollama shows a useful offline state.
3. Model roles are discovered, configurable and validated; no model is assumed or downloaded. If no tool-capable primary is assigned, chat-only mode is clearly shown.
4. Memory lives as readable Markdown under `~/Desktop/Fuse-Memory/`.
5. Text and vector retrieval return relevant cited files without loading the entire directory.
6. Memory proposals, dedupe, conflicts, versions and restore work on real files.
7. Dreaming produces reviewable, traceable changes and preserves history.
8. A chat run continues when the browser is closed.
9. A task survives a worker restart and resumes from a checkpoint.
10. Scheduled jobs, heartbeats, standing instructions and reminders work with timezone support.
11. Notifications are deduplicated and quiet hours are respected.
12. Skills are discovered, imported, enabled/disabled and loaded on demand.
13. Tool permissions, approvals and audit logs are enforced by the application.
14. Task artifacts can be written only inside an approved workspace sandbox and are recorded with checksums.
15. The interface is polished, responsive, accessible and populated only with real data.
16. Unit, integration, evaluation and end-to-end tests pass for the implemented slice.
17. No cloud inference, SQLite, Redis, unrestricted shell or unapproved filesystem access exists.

## 21. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Ollama tool-calling is inconsistent across models | Native-tool capability gate, strict Zod validation, bounded retries, chat-only degraded mode and live evals. |
| 48 GB memory pressure from multiple large models | At most two large models, role warnings, `/api/ps` visibility, small fast/embedding models. |
| pgvector dimension mismatch | Fixed 1024-d column, compatibility validation, explicit re-embedding migration. |
| Prisma friction with vector/FTS | Raw parameterised SQL for those queries; migrations own extension and indexes. |
| File/database drift | Files always win, startup reconciliation, manifest, background scan, repair UI. |
| Duplicate or conflicting memory | Content hashes, semantic dedupe, conflict records, proposals and version history. |
| Long-running task stuck | Bounded steps, checkpoints, job expiration, cancellation, retry and dead-letter handling. |
| Worker crash mid-action | Idempotency keys, checkpoint replay and “do not repeat completed steps” rule. |
| Prompt injection from files/skills | Treat content as data, delimit it, enforce permissions outside the model, approval for side effects. |
| Existing Brain-Bash database disrupted | Separate container, volume, database, user and port; no destructive commands. |
| macOS sleep stops execution | Document behaviour clearly; resume queued work on wake; no false “always running” claim. |
| Over-scoped first delivery | Vertical slices; no mock UI presented as complete; report limitations every phase. |

## 22. Decisions already made

- Architecture B: pnpm monorepo, Next.js web, separate worker, shared packages.
- PostgreSQL + pgvector, dedicated Docker service and volume; existing database untouched.
- Prisma ORM and pg-boss.
- PostgreSQL for structured state, queue, events, checkpoints, metadata and embeddings.
- Markdown files are canonical memory; database indexes are rebuildable.
- Ollama is the only inference provider.
- No Redis, SQLite, cloud fallback or arbitrary shell.
- Localhost-only by default.
- Amber/graphite/Inter workbench visual direction, dark-first.
- Chat runs execute in the worker, not in the browser request.
- External skills are read-only until explicitly imported.

## 23. Remaining builder choices

These are implementation details a competent builder can settle without changing the product:

- exact Prisma column definitions for pgvector and tsvector;
- whether to use a small filesystem watcher or scan polling, provided external edits are detected;
- SSE polling interval versus PostgreSQL `LISTEN/NOTIFY`;
- exact component library composition within the established visual system;
- whether to use a single settings page with tabs or split settings routes;
- test database naming and local test-run scripts;
- the first set of built-in FUSE skills;
- the exact launchd plist and optional auto-start installer;
- the native notification wording and quiet-hours defaults.

Resolved during the builder check:

- Tool use is native-only; there is no prompt-based JSON tool fallback.
- No outbound web access in v1.
- Vision is configuration-only in v1.
- Skills are discovered from the listed `SKILL.md` roots and imported only with approval.
- Backup/restore covers memory + PostgreSQL, with staging and typed confirmation.
- V1 uses a documented two-process workflow; launchd supervision is optional hardening.
- Knowledge-tree documents can be proposed by extraction/dreaming.
- In-app notifications are default; macOS notifications are opt-in.
- Task outputs use a dedicated approved `~/Desktop/Fuse-Workspace/` sandbox, separate from memory.

If a choice would expand permissions, introduce a cloud service, delete data, use a model/download unexpectedly, or change the canonical memory contract, it must come back to the user before implementation.
