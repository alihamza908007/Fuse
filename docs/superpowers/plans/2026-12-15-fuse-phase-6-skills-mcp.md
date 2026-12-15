# FUSE Phase 6 — Skills and MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Phase 6: a `@fuse/extensions` package owning skill discovery/import/matching and an MCP client, integrated through the existing tool registry, with web APIs and UI per the design.

**Architecture:** Approach A. A new workspace package `packages/extensions` owns discovery, import, matching and the MCP client. The worker runs job handlers and resolves skills/MCP tools before `runAgentTurn`. Web owns validation, queueing, persistence and UI. Skills are injected as delimited untrusted context; MCP servers require preview-token authorisation, tools start disabled, tool grants are revoked on config/definition change, and admission is linearised with fail-closed audit.

**Tech Stack:** pnpm monorepo, TypeScript strict, Zod, Prisma 6.19 (additive migration), vitest. Node ≥ 22.12, ESM. Runtime deps: `@modelcontextprotocol/sdk`, `undici`, `ipaddr.js`.

**Spec:** `docs/superpowers/specs/2026-12-15-fuse-phase-6-skills-mcp-design.md`

## Global Constraints

- TypeScript strict; Zod at every external boundary; ESM; Node ≥ 22.12.
- Never edit applied Prisma migrations; add new ones. Verify on `fuse_test` before touching `fuse`.
- Mutation APIs are origin-protected with `isSameOriginMutation` and audited with `recordAuditEvent`.
- Never log memory contents, skill instruction bodies, MCP arguments or server secrets; masked secrets are never written back as literal values.
- Existing chat/task prompts and outputs must be unchanged when no skill or MCP feature is active; built-in tools keep the 15 s timeout and gain abort wiring without behaviour change.
- External skill roots are read-only; source `SKILL.md` files are never rewritten.
- `extensions`/`extensions-dlq` queues are added to `@fuse/queue`; job kinds: `skills_discover`, `skill_enable`, `skill_disable`, `skill_import`, `mcp_test`, `mcp_invalidate`.
- Skills are untrusted reference material; imported skill content cannot grant tools; MCP authorisation, server enablement and tool enablement are three separate permissions.
- Skill import must verify the staged copy against the previewed `bundleHash` (TOCTOU-safe); MCP call/test admission is a linearised transaction with fail-closed audit intent; metadata/link-local destinations are always blocked; local argument validation enforces only type/required/enum/items/additionalProperties.

## Review Focus

1. **Import TOCTOU** — a source mutated after the pre-check but before staging must be rejected (staged copy hash mismatch), temp dir removed, nothing renamed.
2. **Admission linearisation** — revocation committing before admission prevents the call; admission before revocation aborts via watchdog; audit intent insert is inside the admission transaction.
3. **IP policy** — metadata/link-local/unspecified/multicast always blocked even with `allowPrivateNetwork`; mixed DNS fails closed; validated addresses are pinned.
4. **Local argument validation** — invalid type, missing required, invalid enum, invalid array item, and undeclared property are rejected before `tools/call` (server not contacted).
5. **No-skill/no-MCP regression** — prompt and tool-budget reservation unchanged when no skill/MCP feature is active.


---

## Task 1: Extension package foundation (Prisma migration, contracts, package skeleton)

**Files:**
- Create: `packages/database/prisma/migrations/20261215120000_extensions/migration.sql`
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/contracts/src/extensions.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/extensions/package.json`
- Create: `packages/extensions/tsconfig.json`
- Create: `packages/extensions/src/index.ts`

**Interfaces:**
- Consumes: existing Prisma/contracts patterns from `packages/database/prisma/schema.prisma`, `packages/contracts/src/*`.
- Produces:
  - Prisma models: `Skill`, `SkillUsage`, `McpServer`, `McpTool` (exact fields per design §6.2), `AgentRun.requestedSkills String[] @default([])`; enums `SkillSource { BUILTIN IMPORTED EXTERNAL }`, `SkillMatchReason { AUTO MANUAL }`, `SkillUsageOutcome { UNKNOWN COMPLETED FAILED CANCELLED }`, `McpTransport { STDIO HTTP }`, `McpServerStatus { UNKNOWN TEST_SUCCEEDED ERROR }`.
  - Zod schemas in `packages/contracts/src/extensions.ts`: `SkillSchema`, `SkillUsageSchema`, `SkillSettingsSchema`, `SkillImportJobSchema`, `McpServerSchema` (redacted), `McpServerInputSchema`, `McpAuthorizationSchema`, `McpToolSchema`, `ExtensionsJobSchema`.
  - Workspace package `@fuse/extensions` with deps: `@fuse/database`, `@fuse/config`, `@fuse/contracts`, `@fuse/queue`, `zod`, `@modelcontextprotocol/sdk`, `undici`, `ipaddr.js`; type-only import of `AgentTool` from `@fuse/agent` (no runtime cycle).

- [ ] **Step 1: Write the additive Prisma migration** for the models/enums above (never edit existing migrations).
- [ ] **Step 2: Run `pnpm --filter @fuse/database typecheck`** (runs `prisma generate` + `tsc --noEmit`) and confirm it passes with the new client types.
- [ ] **Step 3: Create the Zod contract schemas** in `packages/contracts/src/extensions.ts` (redacted `McpServerSchema`/`env`/`headers`; job union per design §6.7).
- [ ] **Step 4: Export the new contract modules from `packages/contracts/src/index.ts`.**
- [ ] **Step 5: Create the `packages/extensions` package skeleton** (`package.json`, `tsconfig.json`, `src/index.ts`) and add it to the workspace.
- [ ] **Step 6: Commit** `feat: phase 6 data model, contracts, and extension package skeleton`.

---

## Task 2: Skill discovery, registry jobs, and skill web APIs

**Files:**
- Create: `packages/extensions/src/frontmatter.ts`
- Create: `packages/extensions/src/discovery.ts`
- Create: `packages/extensions/src/settings.ts` (read/write `AppSetting.extensions.skills`)
- Create: `packages/extensions/src/jobs.ts` (handlers for `skills_discover`, `skill_enable`, `skill_disable`)
- Modify: `apps/worker/src/index.ts` (register extensions queue handlers)
- Create: `apps/web/src/app/api/v1/skills/route.ts` (GET)
- Create: `apps/web/src/app/api/v1/skills/discover/route.ts` (POST)
- Create: `apps/web/src/app/api/v1/skills/[id]/usage/route.ts` (GET)
- Create: `apps/web/src/app/api/v1/skills/settings/route.ts` (GET, PATCH)
- Create: `tests/integration/skills-discovery.test.ts`

**Interfaces:**
- Consumes: `@fuse/database` client, queue `enqueueExtensionsJob`, `isSameOriginMutation`, `recordAuditEvent`, Zod contracts.
- Produces:
  - `parseSkillFrontmatter(path): { ok: true; name; description; version?; license?; allowedTools?; metadata? } | { ok: false; reason: string }`
  - `discoverSkills(roots): { skills: Skill[]; diagnostics: Array<{ path: string; reason: string }> }`
  - `seedBuiltinSkills(): Promise<void>` (idempotent; preserves `enabled`)
  - `slugify(name: string): string` (lowercase, hyphenated, ≤ 64 chars; hash suffix on collision)
  - Web route responses per design §6.7 (list, discover counts+diagnostics, settings get/patch).

- [ ] **Step 1: Write failing unit tests** for frontmatter parsing (valid, missing name/description, malformed YAML) and slug derivation/collision stability (`packages/extensions/src/frontmatter.test.ts`, `slug.test.ts`).
- [ ] **Step 2: Run** `pnpm vitest run packages/extensions/src` (expected FAIL: modules missing).
- [ ] **Step 3: Implement** `frontmatter.ts` and `slugify` (minimal YAML frontmatter parser for the limited keys; strict result type).
- [ ] **Step 4: Write failing unit/integration tests** for discovery over temp roots (valid, malformed diagnostic, disabled root, symlink escape) and registry upserts (skips already-imported rows; `skills/imported/` rescans mark `IMPORTED`).
- [ ] **Step 5: Implement** `discovery.ts` (walk depth 3, caps 1,000 entries/scan; skip hidden dirs; >1 MB files; malformed diagnostics).
- [ ] **Step 6: Write tests** for settings persistence and `POST /api/v1/skills/discover` (enqueues `skills_discover` job; web does no filesystem work).
- [ ] **Step 7: Implement** `settings.ts`, web skill discovery/settings routes (origin check, Zod, audit, 202 for enqueue).
- [ ] **Step 8: Commit** `feat: phase 6 skill discovery and registry APIs`.

---

## Task 3: Skill import (staged copy verification, atomic rename)

**Files:**
- Create: `packages/extensions/src/import.ts`
- Create: `tests/integration/skills-import.test.ts`

**Interfaces:**
- Consumes: `Skill` rows, `contentHash`/`bundleHash`, memory root, `Fuse-Memory` layout.
- Produces:
  - `importSkill({ skillId, bundleHash }): Promise<{ ok: true; skillId: string } | { ok: false; code: "SKILL_CHANGED" | "DESTINATION_EXISTS"; message: string }>`
  - Copy rules: path-confined, symlink-safe (lstat, reject symlinks), caps 200 files/10 MB, files >1 MB rejected; stage in temp dir under the memory root; verify staged copy's `contentHash`/`bundleHash` against expected; delete temp on mismatch; only then atomic rename to `<Fuse-Memory>/skills/imported/<slug>/`.

- [ ] **Step 1: Write tests** for: source matches → import success (row becomes `source = IMPORTED`, `storagePath` set, `enabled` stays false); destination exists → reject; source mutated between pre-check and copy → reject with `SKILL_CHANGED` and temp dir removed; symlink in source → reject; file >1 MB → reject; caps exceeded → reject.
- [ ] **Step 2: Run** `pnpm vitest run packages/extensions/src/import.test.ts tests/integration/skills-import.test.ts` (expected FAIL).
- [ ] **Step 3: Implement** `import.ts` (staged copy + hash verify + atomic rename).
- [ ] **Step 4: Commit** `feat: phase 6 import verifies staged copy before rename`.

---

## Task 4: Skill matching, injection, usage recording, and agent runtime seam changes

**Files:**
- Create: `packages/extensions/src/matching.ts`
- Create: `packages/extensions/src/injection.ts`
- Modify: `packages/agent/src/runtime.ts`
- Create: `tests/integration/skills-matching.test.ts`
- Test: `packages/extensions/src/matching.test.ts`, `packages/extensions/src/injection.test.ts`

**Interfaces:**
- Consumes: `Skill` rows, Ollama embeddings (`EMBEDDING` role, 1024 dims), agent `AgentTurnInput`, `AgentTool`, `executeTool`.
- Produces:
  - `scoreSkills(skills, text, { minScore = 0.35, autoMatchLimit = 3 }): Array<{ skill: Skill; score: number }>` (score = `0.75 * cosine + 0.25 * keywordScore`; ties break by slug).
  - `buildSkillContext(skills, { maxInstructionsChars = 6000, tokenBudget }): { skills: Array<{ slug: string; name: string; instructions: string }>; truncated: boolean }`
  - Skill context block template with delimiters and untrusted warning.
  - `runAgentTurn` accepts optional `skillContext` and injects the block after core memory and before retrieved memory; `context.built` gains `skills`, `skillTokens`, `skillsTruncated`.
  - `AgentTool` gains optional `timeoutMs`; `AgentToolContext` gains `signal`; `executeTool` runs each handler under `timeoutMs ?? 15_000` with a per-call abort controller linked to the run signal.
  - MCP tools (from Task 7) will set `timeoutMs = 30_000`; built-ins keep 15 s.

- [ ] **Step 1: Write failing tests** for keyword scoring/thresholding, deterministic top-k, budget truncation, and injection block content (delimiters, untrusted warning, truncation note).
- [ ] **Step 2: Run** `pnpm vitest run packages/extensions/src` (expected FAIL).
- [ ] **Step 3: Implement** `matching.ts` (embedding maintenance via raw SQL, keyword fallback on embedding failure) and `injection.ts`.
- [ ] **Step 4: Write failing tests** for `runAgentTurn` skill injection (unchanged prompt when `skillContext` absent; `context.built` gains skills fields) and tool timeout/abort (MCP tool gets 30 s, built-in 15 s; timeout actually aborts via signal).
- [ ] **Step 5: Implement** the `runtime.ts` seam changes (minimal edits; preserve existing behaviour when no skill/MCP).
- [ ] **Step 6: Extend Task 4 tests to cover** `SkillUsage` rows (skillId, runId, taskId?, matchedBy, outcome, durationMs; deduped per [skillId, runId]; chat runs keyed by run id, task steps keyed by step id with taskId set; usage write failures swallowed).
- [ ] **Step 7: Cover explicit per-message skill selection** — `POST /conversations/[id]/messages` and `/regenerate` accept optional `skills: string[]`; enabled slugs stored in `AgentRun.requestedSkills`; unknown/disabled slugs ignored (reported in run event); chat composer gets a compact multi-select; matching chips appear in the run activity.
- [ ] **Step 8: Commit** `feat: phase 6 skill matching, injection, usage and agent runtime seam`.

---

## Task 5: Skill enable/disable jobs and Skills Explorer UI

**Files:**
- Create: `apps/web/src/app/skills/page.tsx`
- Create: `apps/web/src/components/skills-explorer.tsx`
- Modify: `apps/worker/src/index.ts` (skill_enable/skill_disable handlers)
- Test: `tests/integration/skills-lifecycle.test.ts`

**Interfaces:**
- Consumes: `Skill` rows, `enqueueExtensionsJob`, skill routes.
- Produces: `POST /api/v1/skills/[id]` semantics: PATCH enqueues `skill_enable`/`skill_disable`, returns 202; worker performs the DB update and audit (`skill_enabled`/`skill_disabled`).

- [ ] **Step 1: Write tests** that PATCH a skill's enabled flag results in a job and then the registry row updated by the worker; external skills rejected 422; UI shows skill cards, usage history, import button, pending job state.
- [ ] **Step 2: Run** `pnpm vitest run tests/integration/skills-lifecycle.test.ts` (expected FAIL).
- [ ] **Step 3: Implement** the worker job handlers and the Skills Explorer UI (explicit untrusted warning, full instruction preview via `GET /skills/[id]`).
- [ ] **Step 4: Commit** `feat: phase 6 skill enable/disable jobs and Skills Explorer`.

---

## Task 6: MCP client library (config, connections, stdio/HTTP, env allowlist, IP validation, lifecycle)

**Files:**
- Create: `packages/extensions/src/mcp/client.ts`
- Create: `packages/extensions/src/mcp/config.ts`
- Create: `packages/extensions/src/mcp/ip.ts`
- Create: `packages/extensions/src/mcp/process.ts` (spawn/kill helpers)
- Test: `packages/extensions/src/mcp/*.test.ts`

**Interfaces:**
- Consumes: `@modelcontextprotocol/sdk`, `undici` dispatcher, `ipaddr.js`.
- Produces:
  - `McpServerConfig` (transport, command/args/env or url/headers, allowPrivateNetwork, revision, configHash)
  - `connectStdio(config): Promise<McpClient>` with env allowlist (PATH, HOME, USER, LOGNAME, SHELL, TMPDIR, TMP, LANG, LC_ALL, LC_CTYPE, TERM) + configured env; no other inheritance.
  - `connectHttp(config)` with URL validation (https except loopback http), redirect rejection, proxy env ignored, custom dispatcher validating every A/AAAA (mixed DNS fails closed), pinned addresses.
  - Process lifecycle: spawn with `shell: false`, explicit argv, own process group (`detached`), piped stdio only; 20 s initialize, 30 s call, 10 s graceful close, SIGTERM→SIGKILL group; stderr ring buffer 32 KB; limits: 4 in-flight calls/server, 8 total, 4 live stdio children, 8 configured servers.
  - `classifyIp(addr)` policy table (public allowed; RFC1918/CGNAT/ULA/loopback need `allowPrivateNetwork`; link-local/metadata/unspecified/multicast/reserved always block).

- [ ] **Step 1: Write failing unit tests** for env allowlist (assert no DATABASE_URL/NODE_OPTIONS/proxy), IP classification table (metadata/link-local always blocked even with allowPrivateNetwork), redirect rejection, URL credentials rejection, socket/path confinement.
- [ ] **Step 2: Run** `pnpm vitest run packages/extensions/src/mcp` (expected FAIL).
- [ ] **Step 3: Implement** config validation, `ip.ts`, `process.ts`, client connect/disconnect/shutdown and test.
- [ ] **Step 4: Commit** `feat: phase 6 MCP client with stdio/HTTP, env allowlist and IP controls`.

---

## Task 7: MCP registry, authorisation, tool adaptation, exposure, admission transactions, fail-closed audit

**Files:**
- Create: `packages/extensions/src/mcp/tools.ts` (MCP tool → AgentTool adaptation, exposedName, description prefix, recursive local argument validator)
- Create: `packages/extensions/src/mcp/schema.ts` (recursive schema validator)
- Create: `packages/extensions/src/mcp/admission.ts` (transactional admission, per-invocation permission checks, audit intent)
- Modify: `packages/agent/src/runtime.ts` (tool budget measurement for MCP tool definitions; tool results caps)
- Test: `packages/extensions/src/mcp/tools.test.ts`, `packages/extensions/src/mcp/admission.test.ts`, `tests/integration/mcp-*.test.ts`

**Interfaces:**
- Consumes: `McpServer`, `McpTool` rows; `AgentTool`; `AgentToolInterrupt`; `recordAuditEvent`.
- Produces:
  - `McpTool.exposedName = mcp__<serverSlug>__<sanitized name>`; description prefixed `[MCP: <name>]`; schema passed as `parameters`; local argument validator (type/required/enum/items/additionalProperties at every nesting level; oneOf/anyOf server-authoritative); invalid args → failed tool result before admission/contact.
  - Exposure caps: ≤24 tools per server (only cap persisted via `exposable`/`blockedReason`); ≤40 per run applied at exposure time; tool-token cap `mcpToolTokenCap = min(1_500, 20% of context budget)`; MCP tool definitions measured and dropped in reverse exposure order.
  - Tool revocation: config change sets every tool `enabled=false`, bumps `permissionVersion`, audits `mcp_tool_grants_revoked`; re-test preserves enablement only when `definitionHash` unchanged, else disables and audits `mcp_tool_definition_changed`.
  - Preview token flow: `POST /mcp/servers/[id]/preview` → opaque `previewToken`; `POST /authorize` requires `{ confirm: true, previewToken }` and runs in one conditional transaction (token hash + expiry + revision guard + `authorizedAt` update).
  - Test job revalidation: job carries `revision` + `configHash`; before any I/O the worker re-checks `authorizedAt != null`, revision, configHash; otherwise `mcp_test_rejected_stale`.
  - Audit fail-closed: admission transaction inserts intent (`mcp_server_test_started` / `mcp_tool_call_started` with `intentId`); failure rolls back → no contact; outcomes recorded after; crash-orphaned intents reconciled as unknown.

- [ ] **Step 1: Write failing tests** for schema validator (unsupported keyword, `$ref`, depth >12, size >8 KB) and local argument validator (each violation case).
- [ ] **Step 2: Write failing tests** for exposedName sanitisation, description prefix, output cap 12,000 chars, isError → failed result, timeout 30 s.
- [ ] **Step 3: Write failing tests** for exposure caps, tool-token budget drop order, and tool revocation on config change / definition change.
- [ ] **Step 4: Write failing tests** for admission linearisation (revocation before admission prevents; after admission aborts via watchdog) and fail-closed audit (intent insert failure → no contact; orphan intent reconciliation).
- [ ] **Step 5: Run** `pnpm vitest run packages/extensions/src/mcp` (expected FAIL), implement, iterate.
- [ ] **Step 6: Commit** `feat: phase 6 MCP tools, admission, revocation and fail-closed audit`.

---

## Task 8: MCP web APIs and MCP management UI

**Files:**
- Create: `apps/web/src/app/api/v1/mcp/servers/route.ts` (GET, POST)
- Create: `apps/web/src/app/api/v1/mcp/servers/[id]/route.ts` (PATCH, DELETE)
- Create: `apps/web/src/app/api/v1/mcp/servers/[id]/preview/route.ts` (POST)
- Create: `apps/web/src/app/api/v1/mcp/servers/[id]/authorize/route.ts` (POST)
- Create: `apps/web/src/app/api/v1/mcp/servers/[id]/test/route.ts` (POST)
- Create: `apps/web/src/app/api/v1/mcp/tools/[id]/route.ts` (PATCH)
- Create: `apps/web/src/app/mcp/page.tsx`
- Create: `apps/web/src/components/mcp-manager.tsx`
- Test: `tests/integration/mcp-apis.test.ts`

**Interfaces:**
- Consumes: `McpServerSchema` (redacted), `McpServerInputSchema`, `McpAuthorizationSchema`, queue enqueue, origin check.
- Produces: endpoints per design §6.7; UI flow Save → Preview → Authorise → Test → enable server → enable tools; all tools disabled by default; secrets redacted; config edit resets authorisation.

- [ ] **Step 1: Write tests** for origin checks, Zod validation, redacted secrets, preview token issuance/expiry, authorize 409s (PREVIEW_EXPIRED_OR_STALE, AUTHORIZATION_REQUIRED), tool PATCH, test 202 + stale job rejection.
- [ ] **Step 2: Run** `pnpm vitest run tests/integration/mcp-apis.test.ts` (expected FAIL).
- [ ] **Step 3: Implement** routes and UI components.
- [ ] **Step 4: Commit** `feat: phase 6 MCP APIs and management UI`.

---

## Task 9: Integration suite, regression, phase closeout report

**Files:**
- Create: `tests/integration/fuse-phase-6-extensions.test.ts`
- Create: `docs/phase-reports/phase-6.md`
- Modify: any existing suites for regressions

**Interfaces:**
- Consumes: all previous tasks.

**Steps:**
- [ ] **Step 1: Write integration tests** covering the design's §9 matrix: discovery diagnostics, import atomicity/TOCTOU, matching top-k/budget, explicit skill selection, usage rows/dedupe, MCP create/authorise/enable gating, test job with fixture stdio server, disabled server exposes no tools, exposure caps and truncation, tool revocation on config/definition change, local arg validation rejections, IP policy (metadata/link-local blocked), audit fail-closed (intent insert failure → no contact), regression (no skills/MCP → same prompt and tool-budget reservation).
- [ ] **Step 2: Run** `pnpm test:integration` and fix gaps.
- [ ] **Step 3: Run** `pnpm typecheck`, `pnpm test`, `pnpm build`.
- [ ] **Step 4: Write** `docs/phase-reports/phase-6.md` following the phase 5 template.
- [ ] **Step 5: Commit** `docs: phase 6 integration suite, regression and report`.

---

Self-review notes: every task references the design sections it implements; the plan intentionally leaves UI copy/layout details open (builder discretion) except where the design pins behavior (flow order, redaction, warning text). Remaining open items (exact frontmatter parser error messages, built-in skill set, fixture MCP stdio server, UI layout) are recorded in the design §10 and assigned to the builder during execution.
