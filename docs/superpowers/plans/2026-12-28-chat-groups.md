# Chat Groups and Chat/Group Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add folder-style chat groups in the sidebar and explicit, confirmed actions to move/delete chats and create/rename/delete groups without ever losing chats.

**Architecture:** Add a `ConversationGroup` Prisma model and nullable `Conversation.groupId` (additive migration), group CRUD and conversation-assignment/delete route hardening, then grouped sidebar rendering with inline create/rename forms, per-chat move/delete menus, and a confirmation dialog in `chat-workspace.tsx`. All mutations stay same-origin protected with sanitized errors; group deletion atomically ungroups its conversations.

**Tech Stack:** Next.js App Router route handlers, Prisma/PostgreSQL, Zod, React client component, existing custom semantic-token CSS, Vitest route tests, Playwright E2E with route interception.

**Spec:** `docs/superpowers/specs/2026-12-28-chat-groups-design.md`

## Global Constraints

- No Tailwind, no raw hex colors, no new external dependencies; use existing semantic CSS tokens and `globals.css`.
- All new mutation routes must call `isSameOriginMutation` and reject cross-origin requests with `403 { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }`.
- Error responses are sanitized objects `{ error: { code, message } }`; never echo database URLs, credentials, SQL or stack traces.
- Group names are trimmed, 1–60 characters, non-empty; duplicates return `409 GROUP_EXISTS`.
- Group deletion never deletes conversations; it moves them to ungrouped in one transaction and reports `ungroupedCount`.
- Chat deletion is refused with `409 CONVERSATION_ACTIVE` while the latest run is active (`isRunActive`).
- Apply the migration additively to both the local `fuse` database and isolated `fuse_test`; never run destructive resets.
- Preserve existing sidebar dropdown/search/deep-link/SSE behavior and viewport constraints at desktop, 390 px and short landscape.
- Run pre-edit GitNexus impact checks for changed symbols, index/detect-changes before each commit, and never push.
- Final gates: `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e`; GitNexus `analyze --index-only` and `detect-changes --scope all --repo .` with no `partial: true`/`truncated: true` markers in detect output.

## Review Focus

- **Group delete must never remove chats:** deleting a group with grouped and ungrouped chats leaves every conversation row intact with `groupId: null`; covered by route unit, integration and E2E tests.
- **Active chat deletion race/UX:** deleting a chat whose latest run is queued or live-running must return `409 CONVERSATION_ACTIVE` and leave messages/runs untouched; covered by route and integration tests plus E2E dialog alert.
- **Concurrent group name/move races:** duplicate create/rename maps Prisma `P2002` to `409 GROUP_EXISTS`; moving a chat to a concurrently deleted group maps `P2003` to `404 GROUP_NOT_FOUND` without changing the chat; covered by route tests.
- **Search and existing sidebar regressions:** grouped sections must not break flat search, active-run labels, scroll containment, Escape close/focus restore, or the mobile flyout; covered by updated existing `chat-history.spec.ts` plus new E2E.
- **Malformed validation input:** empty/whitespace/61-character/non-string group names, invalid conversation bodies, extra strict keys and missing ids return 422/404 without writes; covered by route unit tests.

---

### Task 1: Add ConversationGroup schema and additive migration

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/database/prisma/migrations/20261228120000_conversation_groups/migration.sql`
- Test: `tests/integration/database.test.ts`

**Interfaces:**
- Produces Prisma model `ConversationGroup` (`id`, `name`, `createdAt`, `updatedAt`, `conversations`) and `Conversation.groupId String?` with relation `group` and `@@index([groupId])`.
- Produces generated `db.conversationGroup` and `Conversation.groupId` typed fields for later tasks.

- [ ] **Step 1: Write the failing schema assertion**

In `tests/integration/database.test.ts`, extend the existing test (or add a second `it`) asserting from `information_schema.tables` that `ConversationGroup` exists and from `information_schema.columns` that `Conversation` has a nullable `groupId` column.

- [ ] **Step 2: Run the integration test to verify it fails**

Run: `set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm vitest run -c vitest.integration.config.ts tests/integration/database.test.ts`
Expected: FAIL because `ConversationGroup`/`groupId` does not exist.

- [ ] **Step 3: Add the Prisma model/relation and migration**

In `schema.prisma` add:

```prisma
model ConversationGroup {
  id            String         @id @default(cuid())
  name          String         @unique
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt
  conversations Conversation[]
}
```

Add to `Conversation`: `groupId String?`, `group ConversationGroup? @relation(fields: [groupId], references: [id], onDelete: SetNull)`, and `@@index([groupId])`.

Create `20261228120000_conversation_groups/migration.sql` with `CREATE TABLE "ConversationGroup" (...)`, `CREATE UNIQUE INDEX "ConversationGroup_name_key"`, `ALTER TABLE "Conversation" ADD COLUMN "groupId" TEXT`, `CREATE INDEX "Conversation_groupId_idx"`, and the `Conversation_groupId_fkey` foreign key `ON DELETE SET NULL ON UPDATE CASCADE`.

- [ ] **Step 4: Apply the migration additively and verify**

Run:
```bash
pnpm --filter @fuse/database generate
pnpm db:deploy
set -a && source .env && set +a && DATABASE_URL="${DATABASE_URL%/*}/fuse_test" pnpm --filter @fuse/database exec prisma migrate deploy
```
Then re-run the integration test from Step 2; expected: PASS. Confirm existing conversations still exist (`SELECT count(*) FROM "Conversation"`).

- [ ] **Step 5: Run impact/detect checks and commit**

Run `node .gitnexus/run.cjs analyze --index-only` and `node .gitnexus/run.cjs detect-changes --scope all --repo .`, review output, then:
```bash
git add packages/database/prisma/schema.prisma packages/database/prisma/migrations/20261228120000_conversation_groups/migration.sql tests/integration/database.test.ts
git commit -m "feat: add conversation groups schema"
```

---

### Task 2: Conversation group API routes

**Files:**
- Create: `apps/web/src/lib/conversation-groups.ts`
- Create: `apps/web/src/app/api/v1/conversation-groups/route.ts`
- Create: `apps/web/src/app/api/v1/conversation-groups/route.test.ts`
- Create: `apps/web/src/app/api/v1/conversation-groups/[id]/route.ts`
- Create: `apps/web/src/app/api/v1/conversation-groups/[id]/route.test.ts`

**Interfaces:**
- Consumes `db` from `@fuse/database`, `isSameOriginMutation`.
- Produces from `conversation-groups.ts`: `GROUP_NAME_MAX_LENGTH = 60`, `conversationGroupNameSchema` (Zod trimmed string min 1 max 60), `prismaErrorCode(error: unknown): string | null` returning `code` for Prisma-like errors.
- `GET /api/v1/conversation-groups` → `200` array of `{ id, name, updatedAt, conversationCount }` ordered by name; `503 GROUP_LIST_FAILED` `"Groups are temporarily unavailable."`.
- `POST /api/v1/conversation-groups` body strict `{ name }` → `201 { id, name, updatedAt }`; `422 INVALID_GROUP` `"Group name must be between 1 and 60 characters."`; `409 GROUP_EXISTS` `"A group with this name already exists."`; `503 GROUP_SAVE_FAILED` `"Could not save the group."`.
- `PATCH /api/v1/conversation-groups/[id]` body strict `{ name }` → `200 { id, name, updatedAt }`; same validation/duplicate codes; `404 GROUP_NOT_FOUND` `"Group not found."` (Prisma `P2025`); `503 GROUP_SAVE_FAILED`.
- `DELETE /api/v1/conversation-groups/[id]` → transaction finds group, `conversation.updateMany({ where: { groupId: id }, data: { groupId: null } })`, deletes group, returns `200 { ok: true, ungroupedCount }`; `404 GROUP_NOT_FOUND`; `503 GROUP_DELETE_FAILED` `"Could not delete the group."`. Never calls conversation delete.

- [ ] **Step 1: Run pre-edit impact check**

Run `node .gitnexus/run.cjs impact "POST" --direction upstream --repo .` (or equivalent available GitNexus CLI/mcp query) and note symbol ambiguity; record findings before creating new routes. These are new files, so no existing callers should change.

- [ ] **Step 2: Write failing route tests**

Collection `route.test.ts`: mock `@fuse/database` with `db.conversationGroup.findMany/create`; test GET mapping `_count.conversations` to `conversationCount`, sanitized GET 503, cross-origin POST 403, whitespace/empty/61-char/non-string/extra-field POST 422 without create, trimmed name create 201, `P2002` → 409 `GROUP_EXISTS`, other create error → sanitized 503.

`[id]/route.test.ts`: mock `db.conversationGroup.update` and `db.$transaction` with `tx.conversationGroup.findUnique/delete` and `tx.conversation.updateMany`. Test PATCH cross-origin/validation/trim/`P2025` 404/`P2002` 409/sanitized 503; DELETE cross-origin, missing group 404 with no update/delete, success calls updateMany then delete and returns `{ ok: true, ungroupedCount: 2 }`, transaction failure sanitized 503.

- [ ] **Step 3: Run tests to verify they fail**

Run: `pnpm vitest run apps/web/src/app/api/v1/conversation-groups/route.test.ts apps/web/src/app/api/v1/conversation-groups/[id]/route.test.ts`
Expected: FAIL because route modules do not exist.

- [ ] **Step 4: Implement the shared helper and routes**

Implement `conversation-groups.ts`, collection route handlers (`runtime = "nodejs"`, `dynamic = "force-dynamic"`), and `[id]` route handlers per the Interfaces contract. Use a local sentinel error for missing group inside the delete transaction and map it to `404 GROUP_NOT_FOUND`; strip `_count` when listing. Keep console error logging metadata-only like existing routes.

- [ ] **Step 5: Run tests to verify they pass**

Re-run the Step 3 command; expected: PASS.

- [ ] **Step 6: Run impact/detect checks and commit**

Run `node .gitnexus/run.cjs analyze --index-only` and `node .gitnexus/run.cjs detect-changes --scope all --repo .`, review output, then:
```bash
git add apps/web/src/lib/conversation-groups.ts apps/web/src/app/api/v1/conversation-groups
git commit -m "feat: add conversation group APIs"
```

---

### Task 3: Conversation assignment, groupId listing, delete hardening and integration coverage

**Files:**
- Modify: `apps/web/src/app/api/v1/conversations/route.ts`
- Modify: `apps/web/src/app/api/v1/conversations/route.test.ts`
- Modify: `apps/web/src/app/api/v1/conversations/[id]/route.ts`
- Create: `apps/web/src/app/api/v1/conversations/[id]/route.test.ts`
- Create: `tests/integration/chat-groups-api.test.ts`

**Interfaces:**
- Consumes Task 1 Prisma fields, Task 2 `conversationGroupNameSchema`/`prismaErrorCode` and group routes if used in integration tests, `isRunActive`, `isSameOriginMutation`.
- `GET /api/v1/conversations` select adds `groupId: true`; response items include `groupId` alongside existing fields and omit run details.
- `PATCH /api/v1/conversations/[id]` body strict `{ groupId: string (1..100) | null }` → `200 { id, groupId }`; `422 INVALID_CONVERSATION` `"Invalid conversation update."`; `404 CONVERSATION_NOT_FOUND` `"Conversation not found."`; `404 GROUP_NOT_FOUND` `"Group not found."` for missing group or Prisma `P2003`; `503 CONVERSATION_UPDATE_FAILED` `"Could not update this conversation."`.
- `DELETE /api/v1/conversations/[id]` → `403 CROSS_ORIGIN`, `404 CONVERSATION_NOT_FOUND`, `409 CONVERSATION_ACTIVE` `"Stop the active run before deleting this conversation."` when latest run active, else `200 { ok: true }`; `503 CONVERSATION_DELETE_FAILED` `"Could not delete this conversation."`.

- [ ] **Step 1: Run pre-edit impact check**

Run `node .gitnexus/run.cjs impact "GET" --direction upstream --repo .` and `node .gitnexus/run.cjs impact "DELETE" --direction upstream --repo .` (or query callers of conversations routes in GitNexus), noting ambiguity; confirm the UI and E2E are the only consumers.

- [ ] **Step 2: Write failing unit tests**

Update `conversations/route.test.ts` fixtures with `groupId` (e.g. `"group-1"`/`null`) and assert GET returns `groupId` and selects it; existing active/sanitized assertions remain.

Create `[id]/route.test.ts` mocking `db.conversation.findUnique`, `db.conversationGroup.findUnique`, `db.conversation.update`, `db.conversation.deleteMany`. Cover:
- PATCH cross-origin 403, malformed bodies (non-object, missing groupId, empty id, extra field) 422 without write, conversation missing 404, target group missing 404, `null` ungroup and valid group assignment return `{ id, groupId }`, `P2003` → 404 `GROUP_NOT_FOUND`, unexpected error sanitized 503 without leaking message.
- DELETE cross-origin 403, missing 404, latest queued/live-running run → 409 `CONVERSATION_ACTIVE` without delete, stale running/completed/no run → 200 `{ ok: true }` and delete, unexpected error sanitized 503.

Run tests to verify they fail (expected: missing PATCH/behavior).

- [ ] **Step 3: Implement route changes**

Add `groupId: true` to list select. Add `PATCH` and harden `DELETE` in `[id]/route.ts` per Interfaces. For DELETE fetch latest run ordered by `createdAt: "desc"` with `take: 1`, use `isRunActive(runs[0])` before `deleteMany`.

- [ ] **Step 4: Verify unit tests pass**

Run: `pnpm vitest run apps/web/src/app/api/v1/conversations/route.test.ts apps/web/src/app/api/v1/conversations/[id]/route.test.ts`
Expected: PASS.

- [ ] **Step 5: Write integration test against real `fuse_test` and make it pass**

Create `tests/integration/chat-groups-api.test.ts` importing db and route handlers. Use unique test prefix names and cleanup in `beforeEach`/`afterAll` (`conversationGroup.deleteMany` by test prefix, `conversation.deleteMany` for test-created titles; runs/messages cascade). Tests:
- create group via POST, assign a conversation via PATCH, list groups GET shows count 1, create another ungrouped conversation, DELETE group returns `{ ok: true, ungroupedCount: 1 }`, group gone and both conversations still exist with `groupId: null`.
- duplicate create/rename returns 409 and original name unchanged; PATCH assignment to missing group returns 404 and leaves conversation `groupId` unchanged.
- create conversation with a `RUNNING` run and fresh `heartbeatAt`; DELETE returns 409 and conversation remains; mark run completed then DELETE returns 200 and conversation/messages are gone.

Run:
```bash
set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm vitest run -c vitest.integration.config.ts tests/integration/chat-groups-api.test.ts
```
Expected: PASS.

- [ ] **Step 6: Run impact/detect checks and commit**

Run GitNexus analyze/detect, review, then:
```bash
git add apps/web/src/app/api/v1/conversations tests/integration/chat-groups-api.test.ts
git commit -m "feat: support moving and deleting conversations safely"
```

---

### Task 4: Grouped sidebar UI with group actions and chat move

**Files:**
- Modify: `apps/web/src/components/chat-workspace.tsx`
- Modify: `apps/web/src/app/globals.css`
- Modify: `tests/e2e/chat-history.spec.ts` (mock group list endpoint)
- Modify: `tests/e2e/phase7.spec.ts` (mock group list endpoint in chat-redirect tests)
- Create: `tests/e2e/chat-groups.spec.ts` (stateful mocks + group CRUD/move tests)

**Interfaces:**
- Consumes Task 2/3 APIs:
  - `GET/POST /api/v1/conversation-groups`, `PATCH/DELETE /api/v1/conversation-groups/[id]`.
  - `GET /api/v1/conversations` items now have `groupId`.
  - `PATCH /api/v1/conversations/[id]` with `{ groupId: string | null }`.
- Component contracts/locators:
  - `Conversation` adds `groupId?: string | null`; groups state `{ id, name, updatedAt, conversationCount }[]` fetched alongside conversations on mount/refresh.
  - In the open `chat-history-panel`, button `New group` reveals an inline form with textbox `aria-label="Group name"`, submit button `Create group`, `Cancel`; empty state still uses existing search/empty messages. Panel-level action errors render in `role="alert"` inside the panel.
  - Non-search nav renders named groups in API order as `<section aria-label="Group <name>">` then an `Ungrouped` section (`aria-label="Ungrouped"`). Each group header has a collapse toggle with `aria-expanded`, visible name/count, and buttons `aria-label="Rename group <name>"`, `aria-label="Delete group <name>"`. Inline rename form has textbox `aria-label="Rename group <name>"`, submit `Save group`, `Cancel`. Empty section text: `No conversations in this group.` / `No ungrouped conversations.`
  - Each conversation renders inside `.conversation-row` with the existing open button keeping its `aria-label` (title or `title — active run`), plus actions toggle `aria-label="Chat actions for <title>"` with `aria-expanded`. Its menu contains label `Move to group`, select `aria-label="Move <title> to group"` with options `Ungrouped` (value `""`) plus group names, and button `Delete chat`. Selecting a group calls PATCH and refreshes conversations/groups.
  - Search mode renders flat search results in the existing `navigation aria-label="Conversations"` and hides group create/sections; conversation rows/actions remain usable.
  - Existing side effect: on group fetch failure set groups `[]` and show panel-only alert `Groups are temporarily unavailable.` without replacing the main chat notice.

- [ ] **Step 1: Run pre-edit impact check**

Run `node .gitnexus/run.cjs impact "ChatWorkspace" --direction upstream --repo .` and review callers/risks; no other component should consume it.

- [ ] **Step 2: Update existing E2E mocks and add stateful group E2E tests**

In `chat-history.spec.ts` `mockChatApis`/`mockTwoChatApis` and inline mocks on `/`, intercept `/api/v1/conversation-groups` GET with `[]` (and with stateful handlers in new file). In `phase7.spec.ts` composer tests that land on `/`, intercept GET conversation-groups `[]`.

Create `tests/e2e/chat-groups.spec.ts` with in-memory arrays `groups`, `chats` (`groupId` nullable, `active`) and route handlers for groups CRUD (including counts/409 duplicate), conversations GET/PATCH/DELETE (including active 409 for `chat-a`), details GET, and search GET. Add tests:
- Create group `Work` via `New group`; verify region `Group Work`; move `Chat A` into `Work` via its actions menu select; assert `Chat A` appears in `GetByRole("region", { name: "Group Work" })` and Chat B stays in Ungrouped.
- Rename `Work` → `Projects` via `Rename group Work`; verify region `Group Projects`.
- Delete `Projects`; verify dialog body says chats move to Ungrouped; confirm; assert `Projects` gone, both chats still visible under Ungrouped, backing chats array length still 2, and active chat `Chat A` remains.
- Assert page `scrollHeight <= innerHeight + 1` at desktop and 390 px mobile after opening grouped panel, panel box fits viewport, and document horizontal overflow `<= 1`.

Run: `pnpm test:e2e -- tests/e2e/chat-groups.spec.ts` (expected fail until UI).

- [ ] **Step 3: Implement grouped sidebar and group/move UI**

Update `chat-workspace.tsx` state/refresh helpers and rendering per Interfaces. Collapse state can be client-only `Set<string>` keyed by group id and `"__ungrouped__"`. Only one chat actions menu open at a time; Escape closes an open menu first, then the panel and restores focus to the toggle. Refresh groups + conversations after every group mutation or chat move; on error display sanitized message from `error.message` or fallback and leave state consistent.

Add CSS in `globals.css` using semantic tokens only: `.conversation-row` flex layout with open link flexing and a compact actions button, `.conversation-actions-menu` positioned/inline within sidebar list without horizontal overflow, `.chat-group-form` inline inputs/buttons, `.chat-group-section`, `.chat-group-header`, `.chat-group-empty`, and focus-visible rules. Keep `.conversation-list` as the internal scroll container and preserve mobile flyout rules.

- [ ] **Step 4: Verify targeted unit/build/E2E**

Run:
```bash
pnpm typecheck
pnpm test
pnpm test:e2e -- tests/e2e/chat-history.spec.ts tests/e2e/chat-groups.spec.ts tests/e2e/phase7.spec.ts
```
Expected: PASS, including existing dropdown/search/Escape/mobile/history tests.

- [ ] **Step 5: Run impact/detect checks and commit**

Run GitNexus analyze/detect, review, then:
```bash
git add apps/web/src/components/chat-workspace.tsx apps/web/src/app/globals.css tests/e2e/chat-history.spec.ts tests/e2e/phase7.spec.ts tests/e2e/chat-groups.spec.ts
git commit -m "feat: add grouped chat sidebar and group actions"
```

---

### Task 5: Chat deletion UI, confirmation dialog, active-run refusal and final verification

**Files:**
- Modify: `apps/web/src/components/chat-workspace.tsx`
- Modify: `apps/web/src/app/globals.css`
- Modify: `tests/e2e/chat-groups.spec.ts`
- Modify: `docs/runbook.md`
- Modify: `docs/phase-reports/phase-7.md` (append short follow-up note if appropriate)

**Interfaces:**
- Consumes Task 3 `DELETE /api/v1/conversations/[id]` and Task 4 actions menu/state.
- Confirmation dialog state `{ kind: "chat" | "group"; id: string; name: string } | null` rendered as `role="dialog" aria-modal="true" aria-labelledby` with:
  - chat title `Delete chat "<title>"?`, body `This permanently deletes the chat and its messages. This cannot be undone.`, confirm button `Delete chat`.
  - group title `Delete group "<name>"?`, body `Chats in this group will move to Ungrouped. Chats are not deleted.`, confirm button `Delete group`.
  - `Cancel` button; Escape closes dialog without closing the sidebar panel; focus moves into dialog (Cancel) and failure message renders `role="alert"` inside dialog while keeping it open.
- Successful chat delete removes/refreshes list; if deleted id equals `conversationId`, reset conversation/messages/run/busy/stream/activity/matched skills to the empty welcome state and clear `?conversation=` with `history.replaceState` (no navigation to another workspace). Group delete uses same dialog and refreshes groups/conversations.

- [ ] **Step 1: Add failing E2E tests**

Extend `tests/e2e/chat-groups.spec.ts`:
- Delete chat with active run: open `/?conversation=chat-a`, open actions for `Chat A`, click `Delete chat`, confirm; server returns 409; expect dialog alert `Stop the active run before deleting this conversation.`, dialog still open, Chat A still present in list; cancel closes it.
- Delete inactive chat with confirmation/cancel: open `/?conversation=chat-b`, delete `Chat B`, cancel first (still present), then confirm; expect Chat B gone, welcome heading visible, URL no `?conversation=`, and mock DELETE request recorded.
- Delete group through dialog confirms chats remain (reuse/verify Task 4 test).
- Mobile dialog usability at 390×844: open confirm dialog, bounding box within viewport, no horizontal overflow.

Run new tests; expected fail.

- [ ] **Step 2: Implement confirmation dialog and chat deletion**

Add dialog state/render and wire both chat/group delete actions through it. Close menus before opening dialog. Update existing Escape keydown effect priority: dialog → close dialog; open actions menu → close menu; panel open → close panel/focus toggle. On delete fetch, parse sanitized `error.message` from JSON with fallback `Could not delete this conversation.`; close dialog and refresh on success; keep dialog with alert on failure. Add `.chat-confirm-backdrop`/`.chat-confirm-dialog`/`.chat-confirm-actions` CSS using semantic tokens, fixed positioning and viewport-safe sizing at `<=720px`.

- [ ] **Step 3: Update docs**

Add a short runbook note that the chat sidebar supports folder-style groups, deleting a group ungroups chats (never deletes them), chat/group deletion asks for confirmation, and chats with active runs must be stopped before deletion. Add a brief Phase 7 follow-up bullet describing the grouped sidebar/actions if consistent with the report style.

- [ ] **Step 4: Run targeted E2E and full verification gates**

Run:
```bash
pnpm test:e2e
pnpm typecheck
pnpm test
set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:integration
set -a && source .env && set +a && DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:eval
pnpm build
```
Expected: all PASS. If existing E2E mocks miss a new endpoint, update them minimally to fulfill expected state.

- [ ] **Step 5: Index, review graph changes and commit**

Run:
```bash
node .gitnexus/run.cjs analyze --index-only
node .gitnexus/run.cjs detect-changes --scope all --repo .
```
Review changed symbols/flows; confirm detect output has no `partial: true`/`truncated: true`. Then:
```bash
git add apps/web/src/components/chat-workspace.tsx apps/web/src/app/globals.css tests/e2e/chat-groups.spec.ts docs/runbook.md docs/phase-reports/phase-7.md
git commit -m "feat: add chat deletion confirmation and active-run guard UI"
```
Do not push.
