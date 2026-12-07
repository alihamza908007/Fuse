# FUSE Phase 2 — Conversation and Agent Vertical Slice

**Status:** In progress  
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

### Remaining for Phase 2

- Build the context builder on the Phase 1 retrieval API, honoring its token budget and rendering file/line citations.
- Add approved memory read/search/proposal tools to the native tool registry, including schema validation, authorization, audit and tool activity events.
- Persisted conversation summaries.
- Token-by-token Ollama streaming; current SSE reports run/message state and delivers the completed assistant response.
- Model-role routing and explicit chat-only behavior when no tool-capable primary role is assigned.
- Approved-root read-only file tools and Ollama model tools.
- Planner and bounded tool loop.
- Regeneration history and reliable worker restart recovery for interrupted runs.
- Post-response memory extraction proposals.
- Markdown/code rendering and polished error/loading states.

## Verification

Foundation and memory-core verification are recorded in [`docs/phase-reports/phase-0.md`](../../phase-reports/phase-0.md) and [`docs/phase-reports/phase-1.md`](../../phase-reports/phase-1.md). Phase 2 implementation-specific verification is still outstanding.

## Known implementation limits

- This is an initial vertical slice, not a completed Phase 2 agent. The worker currently makes a plain chat request and does not call tools or perform retrieval.
- SSE polls persisted run state and emits updates; the model response itself is not streamed token by token yet.
- If a worker exits while a run is `RUNNING`, a recovery/lease policy is still required before claiming restart recovery.
