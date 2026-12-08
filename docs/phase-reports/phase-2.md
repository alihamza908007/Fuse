# Phase 2 — Conversation and Agent Verification Report

**Verified:** 2026-12-08  
**Implementation status:** Phase 2 conversation and agent scope is implemented and passes automated verification. A live end-to-end run completed successfully using a temporary local model role (`lfm3-omni:2b`), then the role and test conversation were removed. Memory retrieval during turns remains unavailable until an embedding role is assigned in Setup.

## Delivered

- Durable `AgentRun` records with lease fields, event sequence, token usage and restart recovery.
- Worker executes `runAgentTurn` (not plain chat): context builder with Phase 1 retrieval and `[path:line-line]` citations, planner, bounded native-tool loop, token streaming, and post-turn summaries and memory proposals.
- Native tool registry: memory read/search/propose, approved-root read-only file tools, and Ollama model tools, each schema-validated and audited with activity events.
- Persisted conversation summaries fed back into later turns.
- SSE replays persisted `AgentRunEvent` records, including `message.delta`, and closes with a terminal snapshot.
- Regeneration via `AgentRun.regeneratesFromId` / `Message.regeneratesMessageId`; superseded branches are hidden from conversations and agent history.
- Chat UI renders Markdown and fenced code, streams assistant text live, shows tool/plan activity, and supports stop and regenerate.
- Tool capability detected from the primary model; non-tool models run in explicit chat-only mode.
- Migrations `20261207210000_agent_runtime` and corrective `20261208000000_message_regeneration` applied to the `fuse` database and the isolated `fuse_test` database.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 13 files, 45 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 3 files, 7 tests |
| `pnpm build` (web) | Passed; includes `/api/v1/conversations/[id]/regenerate` |
| Prisma migrate status | All 5 migrations applied to `fuse` and `fuse_test` |
| Live agent run | Passed: run completed, assistant reply persisted, `context.built` and `message.delta` events recorded; temporary role and conversation removed |

## Notes

- `runAgentTurn`, worker branch selection, and the Ollama streaming client are covered by unit tests with a fake client and mocked database/memory.
- Integration tests use the existing isolated `fuse_test` database and never the development database.
- Memory writes remain review-only; the agent only creates proposals.
- Retrieval reports `retrieval.unavailable` until an embedding model role is assigned; the turn still completes with core memory and conversation history.
