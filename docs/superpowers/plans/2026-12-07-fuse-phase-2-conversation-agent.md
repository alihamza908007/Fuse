# FUSE Phase 2 — Conversation and Agent Vertical Slice

**Status:** Implemented; automated and live smoke verification passing  
**Started:** 2026-12-07  
**Baseline:** Phase 0 implementation is verified, with workspace initialization awaiting user approval. Phase 1 memory core is implemented and verified; its first live index awaits embedding-role assignment.

## Phase naming

The canonical numbering follows the product design roadmap: setup, database, worker heartbeat and initial shell are Phase 0; indexed memory is Phase 1; conversation and agent are Phase 2. Phase 2 retrieval and memory tools depend on Phase 1 retrieval services.

## Design scope

From `docs/superpowers/specs/2026-12-07-fuse-design.md`:

- Conversations, messages, summaries and search.
- Durable agent runs through the worker and SSE.
- Context builder, model routing, planning and a bounded native-tool loop.
- Memory tools, read-only filesystem tools and Ollama tools.
- Chat rendering, streaming, stop and regenerate.
- Post-response memory extraction proposals.

## Progress

### Implemented in the initial slice

- Added PostgreSQL/Prisma conversation, message and agent-run records with a migration.
- Added conversation listing/creation, message submission, run status, cancellation and SSE update routes.
- Added case-insensitive conversation/message search with a search field in the workspace.
- Added a worker queue poller that claims queued runs and invokes the configured Ollama model.
- Worker context includes the seeded identity, soul, user, memory index and instruction files when present.
- Added cancellation polling and passes an abort signal into the Ollama request.
- Worker heartbeats continue during model generation.
- Added a chat workspace surface with conversation navigation, composer, status, stop and local-model labeling.
- Mutating API routes reject cross-origin requests.

### Implemented after worker wiring

- Context builder consumes Phase 1 retrieval, honors `FUSE_CONTEXT_TOKEN_BUDGET`, includes core memory and persisted summaries, and renders `[path:line-line]` citations with `context.built` events.
- Native tool registry: `read_memory`, `search_memory`, `propose_memory` (review-only), approved-root read-only file tools, and Ollama model tools, all schema-validated with audit and `tool.*` activity events.
- Planner for complex requests (FAST role, falling back to PRIMARY) and a bounded tool loop capped by `FUSE_MAX_AGENT_STEPS`.
- Persisted conversation summaries written after enough new messages, then fed back into later turns.
- Token-by-token Ollama streaming through `chatStream`; SSE replays persisted `AgentRunEvent` records (including `message.delta`) and finishes with a terminal snapshot.
- Worker persists the assistant message and token usage, then proposes memory extractions after the turn completes.
- Worker lease heartbeats plus stale-run requeue and attempt-limit failure recovery for interrupted runs.
- Regeneration history using `AgentRun.regeneratesFromId` / `Message.regeneratesMessageId`; superseded branches are hidden from conversations and agent history.
- Chat renders Markdown and fenced code, streams assistant text live, shows tool/plan activity, and exposes a stop/regenerate control.
- Tool capability is detected per primary model; models without tool support run in explicit chat-only mode.

### Remaining follow-ups

- Assign an embedding model role in Setup to enable retrieval during turns (turns currently report `retrieval.unavailable`).
- Optional richer code highlighting and per-tool activity UI.

## Verification

Foundation and memory-core verification are recorded in [`docs/phase-reports/phase-0.md`](../../phase-reports/phase-0.md) and [`docs/phase-reports/phase-1.md`](../../phase-reports/phase-1.md). Phase 2 automated verification is recorded in [`docs/phase-reports/phase-2.md`](../../phase-reports/phase-2.md).

## Known implementation limits

- The agent runtime, tool loop, streaming, recovery and regeneration are implemented and were smoke-tested end to end with a temporary local model role.
- Tool use is enabled only when the selected primary model reports the `tools` capability; otherwise the same model answers in chat-only mode.
- Conversation regeneration keeps prior branches in the database but hides superseded messages from the UI and from agent history.
- Memory retrieval during turns requires an embedding role; until assigned, turns continue with core memory and conversation history.
- Memory proposals remain review-only; the agent never writes canonical memory files directly.
