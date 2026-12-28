# Chat Groups and Chat/Group Actions Design

**Date:** 2026-12-28
**Status:** Awaiting approval

## Intent and why

Users can create and search conversations, but cannot organize them or remove them from the UI. The sidebar needs lightweight folder-style groups and explicit actions to move or delete chats and to create, rename, or delete groups.

## Decisions

- Folder-style grouping: each conversation belongs to at most one group (`groupId`, nullable). Conversations without a group appear under **Ungrouped**.
- Group deletion never deletes chats. Its conversations are moved to **Ungrouped** in the same transaction.
- Chat and group deletion require an explicit confirmation dialog.
- Deleting a chat is refused while it has an active run (`409 CONVERSATION_ACTIVE`); the UI explains that the run must be stopped first.
- New and existing chats start ungrouped; moving a chat to a group happens from the sidebar action menu.
- No drag-and-drop, no multi-label tags, no group-level chat creation target in the composer in this change.
- Search remains a flat result list across all conversations (including grouped ones).

## Data model and migration

Add a Prisma model and relation, with a new migration:

```prisma
model ConversationGroup {
  id            String         @id @default(cuid())
  name          String
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt
  conversations Conversation[]
  @@unique([name])
}
```

- `Conversation` gains `groupId String?`, `group ConversationGroup? @relation(fields: [groupId], references: [id], onDelete: SetNull)`, and `@@index([groupId])`.
- Group names are trimmed, 1–60 characters, non-empty; duplicate names return `409 GROUP_EXISTS`.
- Deleting a group relies on `onDelete: SetNull`, and the API performs group deletion + ungrouping atomically so the response reports the number of conversations moved to Ungrouped.
- Existing conversations migrate as ungrouped with no data loss.

## API

All mutation routes are same-origin protected (`isSameOriginMutation`) and return sanitized error codes/messages.

- `GET /api/v1/conversation-groups`
  - Returns groups ordered by name, each with `id`, `name`, `updatedAt`, `conversationCount`.
- `POST /api/v1/conversation-groups`
  - Body `{ name }`; returns `201` group. Validation errors `422 INVALID_GROUP`; duplicates `409 GROUP_EXISTS`.
- `PATCH /api/v1/conversation-groups/[id]`
  - Body `{ name }`; renames a group; `404 GROUP_NOT_FOUND`, `409 GROUP_EXISTS`.
- `DELETE /api/v1/conversation-groups/[id]`
  - Deletes the group and ungroups its conversations atomically; returns `{ ok: true, ungroupedCount }`. Never deletes conversations.
- `GET /api/v1/conversations`
  - Adds `groupId` to each returned conversation (backward-compatible additive field).
- `PATCH /api/v1/conversations/[id]`
  - Body `{ groupId: string | null }`; validates the conversation and target group exist, updates assignment, returns `{ id, groupId }`. `404 CONVERSATION_NOT_FOUND` / `GROUP_NOT_FOUND`.
- `DELETE /api/v1/conversations/[id]`
  - Adds origin/error handling and active-run guard; refuses with `409 CONVERSATION_ACTIVE` if the latest run is active, otherwise deletes the conversation (existing FK cascades remove messages/runs/summaries/links; tasks are detached by existing `SetNull`). Returns `{ ok: true }`.

## UI

In the chat sidebar’s **Recent chats** panel, using existing semantic tokens only:

- A **New group** action opens a compact inline create form (name input, Create/Cancel). Create/rename/delete show inline errors without clearing the panel.
- Group sections are collapsible headers (name, count, toggle) with per-group actions (rename, delete). Sections are ordered by name, with **Ungrouped** shown after named groups; all sections are collapsible.
- Each conversation row keeps opening the chat on row click and shows a compact actions menu/toggle (`Move`, `Delete`) that does not trigger conversation open.
  - `Move` lists **Ungrouped** plus all groups; selecting one calls `PATCH /api/v1/conversations/[id]`.
  - `Delete` opens a confirmation dialog; on confirm calls `DELETE`, removes it from the list, and clears the active chat if it was selected.
- Group rename opens an inline prefilled input; group delete opens a confirmation dialog explaining that chats will be moved to **Ungrouped**, not deleted.
- Deleting the currently open chat resets the message panel to the empty/welcome state and updates the URL state without navigating away.
- Search mode shows the existing flat search results and hides group sections/actions that do not apply; clearing the search restores grouped view.
- Follow existing dropdown behavior: selecting a chat closes the panel; Escape closes the panel and returns focus to the toggle. Dialogs/menus are keyboard accessible with visible focus and `aria-*` labels.
- Mobile rail flyout keeps the same panel content, with menus/dialogs usable within viewport and no horizontal overflow or page scroll.
- All UI changes stay in `chat-workspace.tsx` + `globals.css`; no new dependencies or Tailwind.

## Edge cases

- Deleting a group while one of its chats is active is allowed (only ungrouping); the conversation remains and its active dot continues.
- Moving an active chat between groups is allowed; grouping does not affect run state.
- Deleting the selected chat while its run is active is refused and the notice explains why.
- A group name collision after a concurrent create returns `409 GROUP_EXISTS` without a partial state.
- API failures preserve the current UI list/state and display a sanitized notice.

## Tests and verification

- Unit/route tests:
  - New group routes: origin protection, payload validation/trim length, CRUD, duplicate mapping, delete-ungroups semantics and counts, sanitized 503s.
  - Conversation routes: `groupId` in list, PATCH assignment/ungroup validation and errors, DELETE origin/active-run/not-found/sanitized failure behavior.
- E2E (`tests/e2e/`):
  - Create/rename/delete group; move chat into group and back to Ungrouped; delete group and confirm chat survives ungrouped; delete chat with confirmation; active-run deletion refusal notice; search still works; no horizontal overflow and bounded viewport at desktop and 390 px.
- Update docs/runbook if chat behavior/API is documented.
- Run `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e`; Prisma migration applied to `fuse_test`/local database as appropriate; GitNexus `analyze --index-only` + `detect-changes --scope all --repo .` with no `partial: true`/`truncated: true`.
- Apply migration without destructive reset; verify existing conversations remain accessible.
