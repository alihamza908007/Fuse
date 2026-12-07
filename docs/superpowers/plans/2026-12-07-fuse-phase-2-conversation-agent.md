# FUSE Phase 2 — Conversation and Agent Vertical Slice

**Status:** In progress  
**Started:** 2026-12-07  
**Baseline:** User reports completion of Phase 1 foundation. The repository also contains uncommitted work; preserve existing changes.

## Phase naming

The Phase 1 implementation plan names the setup, database, worker heartbeat and command-center foundation “Phase 1.” The product design roadmap names those same foundations “Phase 0” and names memory indexing “Phase 1.” This work follows the user's stated sequence: foundation completed, now Phase 2 conversation and agent work. Memory indexing and Explorer remain future work unless the phase boundary is clarified later.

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

- Persisted conversation summaries.
- Token-by-token Ollama streaming; current SSE reports run/message state and delivers the completed assistant response.
- Model-role routing and explicit chat-only behavior when no tool-capable primary role is assigned.
- Context budgeting and retrieval from indexed memory.
- Native tool registry, schema validation, authorization, audit and tool activity events.
- Memory read/search/proposal tools, approved-root read-only file tools, and Ollama model tools.
- Planner and bounded tool loop.
- Regeneration history and reliable worker restart recovery for interrupted runs.
- Post-response memory extraction proposals.
- Markdown/code rendering and polished error/loading states.

## Verification

No tests or typecheck/build commands have been run in this implementation turn. Workspace dependency links were added to the lockfile without changing resolved third-party packages.

## Known implementation limits

- This is an initial vertical slice, not a completed Phase 2 agent. The worker currently makes a plain chat request and does not call tools or perform retrieval.
- SSE polls persisted run state and emits updates; the model response itself is not streamed token by token yet.
- If a worker exits while a run is `RUNNING`, a recovery/lease policy is still required before claiming restart recovery.
