# Phase 6 — Skills and MCP Report

**Verified:** 2026-12-18
**Implementation status:** Phase 6 skills and MCP scope is implemented, audited and verified against the isolated `fuse_test` database. Both Phase 6 migrations are applied to `fuse_test` and the development `fuse` database (`prisma migrate deploy`).

## Delivered

- Database: `Skill`, `SkillUsage`, `McpServer` and `McpTool` with their enums. Migration `20261215120000_extensions` creates the tables; additive migration `20261216120000_extension_foreign_keys` adds the cascading `SkillUsage.skillId → Skill.id` and `McpTool.serverId → McpServer.id` foreign keys the Prisma schema declares (the first migration omitted them, so deletes had been leaving orphaned rows).
- Contracts (`@fuse/contracts`): strict Zod schemas for skills, skill settings/import and usage plus `McpServerInputSchema`, `McpPreviewSchema`, `McpAuthorizationSchema`, the redacted server/tool shapes and the `mcp_test` / `mcp_invalidate` extension jobs.
- Skills (`@fuse/extensions`): minimal frontmatter parser, stable slug derivation, symlink-confined discovery, persisted settings, staged-copy import that hashes the staged bytes before an atomic rename, built-in seeding, keyword-only matching with budgeted skill blocks, worker-side enable/disable and idempotent per-run usage upserts.
- Skills APIs: `GET/PATCH /api/v1/skills`, `GET /api/v1/skills/[id]`, `GET /api/v1/skills/[id]/usage`, `POST /api/v1/skills/discover`, `POST /api/v1/skills/import`, `PATCH /api/v1/skills/settings`. Web validates requests, enqueues worker jobs, and serves only registry rows (no live web-side file reads).
- Chat integration: enabled-skill multi-select in the composer with explicit `requestedSkills`, worker-side auto/manual resolution, `skill.matched` events, `skillContext` injection and usage recording. Matched skills are shown as chips.
- MCP library (`@fuse/extensions/src/mcp/*`):
  - `ip.ts`: central IPv4/IPv6 classifier (RFC1918, CGNAT/Tailscale, ULA, loopback, link-local, cloud metadata, unspecified, multicast, documentation, benchmarking, transition ranges). `allowPrivateNetwork` only unlocks private/loopback; metadata and link-local stay blocked.
  - `schema.ts`: recursive exposure validator (8 KB, depth 12, 200 properties, enum 100, `oneOf`/`anyOf`) and the local argument validator (type/required/enum/items/`additionalProperties`).
  - `config.ts`: canonical config hashing, safe secret masking/merging, preview-token hashing/verification, URL rules (HTTPS, loopback HTTP, no credentials) and redacted response shapes.
  - `transport.ts`: custom stdio transport (`shell: false`, explicit argv, own process group, pipe-only stdio, env allowlist, 32 KB stderr ring, 2 MB message cap, SIGTERM→SIGKILL group termination) and a pinned undici HTTP dispatcher that classifies every resolved A/AAAA record, refuses redirects and caps responses.
  - `client.ts`: connection cache keyed by `id:configHash`, 20 s initialize / 30 s call / 10 s close timeouts, concurrency limits (4/server, 8 total, 4 live stdio, 8 configured servers), paginated discovery with repeated-cursor detection, sanitised errors and shutdown/invalidation helpers.
  - `admission.ts`: transactional create/update/preview/authorise/delete/set-tool, per-invocation admission for tests and calls, audit-intent writes in the same transaction, outcome writers and startup reconciliation of crash-orphaned intents.
  - `tools.ts`: name sanitisation/exposure, definition hashing, 12,000-character result summaries, tool adaptation with local validation before admission, a 1 s permission watchdog, abortable calls, fail-closed audit, per-run caps (24/server, 40/run) and `mcp.unavailable` / `mcp.tools.truncated` events.
  - `jobs.ts`: queued `mcp_test` admission/blocking checks, discovery persistence that revokes changed grants, preserves unchanged ones, keeps existing tools on incomplete listings, and `mcp_invalidate`.
- Agent runtime: `AgentToolContext.signal` linked per call, abortable timeouts (built-ins 15 s, MCP 30 s), MCP tool-token budgeting (`min(1500, 20% of context budget)`, reverse exposure order), measured tool reservations when MCP tools exist (unchanged otherwise), and `skills`/`skillTokens`/`skillsTruncated` on `context.built`.
- Worker: `mcp_test`/`mcp_invalidate` dispatch on the existing `extensions` queue, MCP tool loading for chat runs and task steps, `shutdownMcpClients()` on shutdown, `reconcileMcpAuditIntents()` at startup and `skill_import` handling.
- MCP web APIs: `GET/POST /api/v1/mcp/servers`, `PATCH/DELETE /api/v1/mcp/servers/[id]`, `POST .../preview`, `POST .../authorize`, `POST .../test`, `PATCH /api/v1/mcp/tools/[id]` — same-origin mutation checks, Zod validation, redacted responses, `McpPermissionError` mapping, sanitized 503s for database/queue failures, and `mcp_test`/`mcp_invalidate` enqueueing.
- UI: a shared `SiteHeader` is used by Chat, Tasks, Skills, MCP, Memory, Automation, Command Center and Setup; the Automation page was rebuilt with structured cards, loading/error/notice states and responsive CSS; `/mcp` implements the ordered Save → Preview → Authorise → Test → enable server → enable tool flow with redacted secrets, `toolsComplete` warnings, delete confirmation and accessible states. No Tailwind was added; styles live in `globals.css`.

## Post-implementation audit fixes

- Conversations: `GET /api/v1/conversations`, `/search` and `/[id]` derive an `active` flag from the latest run (`QUEUED`, or `RUNNING` with a heartbeat within 90 s; stale `RUNNING` rows ignored) and surface sanitized 503s when the database is unreachable; the chat sidebar shows a green dot for active conversations and handles network/unavailable errors.
- Skills: frontmatter parser handles CRLF, block lists and metadata; settings support `~`, `FUSE_SUPERPOWERS_SKILLS_DIR` and unresolved-path reporting; discovery rescans imported skills by `storagePath` with deterministic slugs/IDs and built-in seeding; matching enforces budgets/truncation; runtime escapes/truncates the skill block and emits `skill.loaded`; import requires `source === EXTERNAL` and stages inside an imported-only directory; slug derivation handles empty/colliding input; per-run requested skills are validated and ignored ones emit `skill.selection_ignored`; usage records default to `UNKNOWN` outcome, include `durationMs`, and are recorded on DLQ failures only when skills were selected.
- MCP: per-server in-flight slots and id+configHash connection caching with cache eviction on error/close and reconnect; partial PATCH preserves transport when unchanged; argument/schema validation uses own-property checks (no prototype-key bypass) and validates enums/types at every nesting level; exposed names sanitize the server slug and stay within 64 characters; MCP server list and test routes return sanitized JSON 503s for database/queue failures; MCP server/tool discovery only deletes tools on complete listings and preserves unchanged grants.

## Post-audit chat cancellation and reply fixes

- Cancellation: `OllamaClient.fetchWithRetry` now keeps the caller abort listener and timeout active through response-body consumption, rejects pre-aborted calls before contacting Ollama, and cleans up only after the body finishes. `runAgentTurn` checks the run signal before starting, between model steps and around every tool call.
- Stop semantics: `DELETE /api/v1/runs/[id]` immediately marks a `QUEUED` run `CANCELLED` (so the UI stops waiting even without a worker), flags `RUNNING` runs for the worker's cancellation poll, and the worker marks the run `CANCELLED` without saving an assistant message when aborted. The chat Stop button shows a stopping state and surfaces network failures.
- Missing replies: worker run history now ends at the run's own user message, and the agent runtime sends the current user message as the final turn even if supplied history ends earlier. This prevents out-of-order queued runs from feeding transcripts that end in an assistant message and producing empty model replies.
- Verification: live HTTP chat completed in ~1.7 s with the expected reply; cancelling a running 1500-word request reached `CANCELLED` in ~0.8 s with no assistant message saved.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 60 files, 301 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 22 files, 182 tests |
| `pnpm build` (web) | Passed; `/mcp`, `/skills`, `/automation`, `/setup` and all existing routes built |
| Live API check | `next start` on `127.0.0.1:3210`: `/api/v1/status`, `/api/v1/conversations`, `/api/v1/skills` and `/api/v1/mcp/servers` return 200 |
| UI smoke check | `next start` on `127.0.0.1:3210`: `/setup`, `/automation`, `/skills` and `/mcp` return 200 and render the shared navigation |
| Migrations | 16 migrations applied to `fuse_test` and `fuse`; the extensions FK migration verified with `prisma migrate deploy` |

## New automated coverage

- Unit: IP classification (including mapped/compatible/transition ranges and always-block metadata), recursive schema/argument validation, config hashing/secret round-tripping/URL rules, tool naming/hashing/output caps, pagination cursor-repeat/page caps, the stdio env allowlist, and agent abort-signal, skill-context and MCP-token-budget behaviour.
- Integration (`tests/integration/fuse-phase-6-extensions.test.ts`): discovery diagnostics, disabled roots, symlink escape, import atomicity/`originPath` retention/overwrite refusal, `SKILL_CHANGED` with temp cleanup, top-k/requested matching, instruction budgeting, usage dedupe, unauthorised MCP creation, stale test-job rejection auditing, per-invocation admission gating, crash-orphan reconciliation, fixture stdio discovery with the test connection closed afterwards, env allowlist proof (`DATABASE_URL`/`NODE_OPTIONS`/proxy variables absent), re-tests preserving an unchanged grant and revoking a changed definition, local argument rejection before any request, and a watchdog abort of an in-flight call after revocation.
- Integration (`tests/integration/mcp-apis.test.ts`): cross-origin rejection, body validation, disabled/unauthorised creation, secret and `configHash` redaction, preview-token issuance and forged/stale rejection, authorisation gating for test/enable, queued test revision/hash, config-change revocation of server and every tool grant, masked-secret preservation, tool enablement gating, invalidation enqueueing and audited deletion.

## Safeguards in force

- Import grants nothing and verifies the staged copy's hashes before renaming; source changes force re-inspection.
- MCP servers are created inert: authorise, enable-server and enable-tool are separate revocable permissions; discovered tools always start disabled.
- Authorisation is bound to an opaque expiring preview token, the current revision and the current config hash.
- Every test/call re-reads server and tool rows; a 1 s watchdog aborts in-flight work on any revision, enablement or `permissionVersion` change. Queue invalidation is only a latency optimisation.
- Audit intent rows commit before external contact; if the intent cannot be written, no contact happens. Authorisation and permission mutations are audited in the same transaction.
- stdio children never inherit the worker environment: only the baseline allowlist plus declared variables; no shell, no inherited proxy variables.
- Remote MCP validates every resolved address at connect time, pins the validated address, refuses redirects/credentials and keeps link-local/metadata destinations blocked even with `allowPrivateNetwork`.
- Tool schemas are validated before exposure; local argument checks reject invalid input before audit or `tools/call`.

## Limitations

- Skill matching is keyword-only in this phase; embeddings are stored/available but not used for scoring.
- Task-step matching scores `buildStepPrompt` output; there is no task-level explicit skill selection.
- MCP streaming/progress notifications are not surfaced in the UI.
- Remote HTTP MCP is exercised by unit-level URL/IP/transport checks, not a live remote endpoint in CI; the fixture suite covers the stdio path end to end.
- One migration correction was required because `20261215120000_extensions` omitted the relational constraints; the additive FK migration cleans any pre-existing orphan rows first.

## Exact commands run

```bash
pnpm typecheck
pnpm test
pnpm test:integration        # DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"
pnpm build
DATABASE_URL="$TEST_URL" pnpm --filter @fuse/database exec prisma migrate deploy
DATABASE_URL="$DATABASE_URL" pnpm --filter @fuse/database exec prisma migrate deploy
```

## Commit status

Phase 6 implementation and audit fixes are committed together on the current branch, building on `312de4d`.
