# Chat History Dropdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the unbounded chat sidebar history with a scrollable `Recent chats (N)` dropdown so the chat workspace stays fixed to the viewport.

**Architecture:** All changes are confined to the chat client component and token-based CSS. The sidebar flex column constrains the dropdown panel; only the conversation list scrolls, while the workspace remains `100dvh`. On compact mobile widths the dropdown panel opens as a bounded flyout next to the icon rail.

**Tech Stack:** Next.js 16, React 19, TypeScript strict, custom CSS with design tokens, Playwright E2E, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-chat-history-dropdown-design.md`

## Global Constraints

- No Tailwind; all styling stays in `apps/web/src/app/globals.css` using semantic tokens and no raw hex colours outside the token blocks.
- No API, database, worker or dependency changes.
- Preserve chat send/cancel/deep-link/SSE behavior, conversation search, active-run dot, empty states, skip link, focus-visible and reduced-motion rules.
- Keep the mobile chat rail at 390px without horizontal overflow.
- Before editing `ChatWorkspace`, run `node .gitnexus/run.cjs impact "ChatWorkspace" --direction upstream --repo .` and report risk.
- Before committing, run `node .gitnexus/run.cjs detect-changes --scope all --repo .`.
- Existing checks must keep passing: unit 70 files / 362 tests, integration 23 files / 186 tests, build, E2E.

## Review Focus

- **Empty history:** with zero conversations the toggle still works, reads `Recent chats (0)` and shows the empty message inside the panel.
- **Search with no matches:** the existing `No matching conversations.` message renders inside the panel without resizing the page.
- **Very long titles:** titles ellipsize inside the scrollable list and do not widen the sidebar or page.
- **Mobile 390px:** toggle remains reachable in the icon rail, the open flyout fits inside the viewport and the page has no horizontal overflow.
- **Short desktop viewport:** the list shrinks and scrolls internally while bottom workspace links stay pinned and the document does not scroll.
- **Escape and selection:** Escape closes the panel and focuses the toggle; choosing a conversation opens it and closes the panel.

---

### Task 1: Scrollable sidebar chat-history dropdown

**Files:**
- Modify: `apps/web/src/components/chat-workspace.tsx`
- Modify: `apps/web/src/app/globals.css`
- Test: `tests/e2e/chat-history.spec.ts`

**Interfaces:**
- Consumes: existing `conversations`, `search`, `searchResults`, `openConversation(id)` and chat sidebar links.
- Produces: toggle button with accessible name `Recent chats (${conversations.length})`, `aria-expanded`, `aria-controls="chat-history-panel"`; panel with `id="chat-history-panel"` and `hidden` when closed; existing search input named `Search conversations` and nav named `Conversations` move inside the panel.

- [ ] **Step 1: Write the failing E2E test**

Create `tests/e2e/chat-history.spec.ts` with mocked chat APIs (30 chats) covering:
1. Dropdown is collapsed by default; toggle has `aria-expanded="false"` and label `Recent chats (30)`; conversations nav is hidden.
2. Opening it sets `aria-expanded="true"`, shows the nav, and the list scrolls internally (`scrollHeight > clientHeight`, `overflow-y` is `auto` or `scroll`) while `document.documentElement.scrollHeight <= window.innerHeight + 1` at 1440×900.
3. Typing `Chat 30` in `Search conversations` filters to the matching chat (mock `/api/v1/conversations/search`); clicking it opens the conversation (`Hello from Chat 30` visible) and closes the dropdown.
4. Escape closes the dropdown and restores focus to the toggle.
5. At 390×844, clicking the toggle opens a flyout whose bounding box fits within the viewport; the list scrolls internally and the document has no horizontal overflow.

- [ ] **Step 2: Run the new test and confirm the expected failure**

Run: `pnpm test:e2e tests/e2e/chat-history.spec.ts`
Expected: FAIL because no button named `Recent chats (...)` exists and the conversation list is always visible.

- [ ] **Step 3: Implement the dropdown behavior in `apps/web/src/components/chat-workspace.tsx`**

- Add `chatsOpen` state (default `false`) and `chatsToggleRef = useRef<HTMLButtonElement>(null)`.
- Add an effect that while `chatsOpen` is true listens for `Escape` on `window`, sets `chatsOpen` false and focuses `chatsToggleRef.current`.
- Replace the `RECENT` label, search input, conversation nav and empty message with a `.sidebar-chats` wrapper containing:
  - Toggle button: `type="button"`, `ref={chatsToggleRef}`, `className="sidebar-chats-toggle"`, `aria-expanded={chatsOpen}`, `aria-controls="chat-history-panel"`, `aria-label={`Recent chats (${conversations.length})`}`, `onClick={() => setChatsOpen((open) => !open)}`. Visible children: `<span className="conversation-icon" aria-hidden="true">◌</span>`, `<span className="sidebar-chats-toggle-text">Recent chats ({conversations.length})</span>`, chevron `<span className="sidebar-chats-chevron" aria-hidden="true">{chatsOpen ? "▾" : "▸"}</span>`.
  - Panel `<div id="chat-history-panel" className="chat-history-panel" hidden={!chatsOpen}>` containing the existing search input, `<nav className="conversation-list" aria-label="Conversations">` buttons and the existing empty `<p className="empty-sidebar">`. Keep search clearing/result selection behavior; conversation button `onClick` sets `chatsOpen` false before `void openConversation(conversation.id)`. Also close the dropdown when `createConversation()` creates a new conversation.

- [ ] **Step 4: Implement the fixed-height layout and scroll CSS in `apps/web/src/app/globals.css`**

- `.workspace`: `height: 100dvh; overflow: hidden;` (keep flex/background). `.sidebar`: add `height: 100dvh; min-height: 0; overflow: hidden;`. `.side-links`: add `flex-shrink: 0;`.
- Add `.sidebar-chats` (column flex, `margin-top: 30px; min-height: 0; flex: 0 0 auto;`) and `.sidebar-chats.open { flex: 1 1 auto; min-height: 0; }`.
- Style `.sidebar-chats-toggle` as the existing muted uppercase label styling with full width, pointer cursor, flex spacing and token hover/focus colors; `.sidebar-chats-chevron` small muted glyph.
- `.chat-history-panel`: column flex, `flex: 1 1 auto; min-height: 0;`; `.chat-history-panel[hidden] { display: none; }`. `.chat-history-panel .conversation-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; align-content: start; }`. Ensure the search input is `flex-shrink: 0`.
- In `@media (max-width: 720px)`: compact toggle (`width: 42px; min-height: 42px; padding: 0; justify-content: center;`), hide `.sidebar-chats-toggle-text` and `.sidebar-chats-chevron`, keep `.sidebar-chats.open { flex: 0 1 auto; }`. Make `.chat-history-panel` a fixed flyout: `position: fixed; top: 16px; left: 74px; z-index: 40; width: min(280px, calc(100vw - 90px)); max-height: calc(100dvh - 32px); padding: 10px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); box-shadow: 0 8px 30px var(--shadow-overlay);` and re-show `.conversation-search` inside the panel with full width.
- Use no raw hex literals; keep reduced-motion behavior intact.

- [ ] **Step 5: Run verification**

Run:
```bash
pnpm --filter @fuse/web typecheck
pnpm test -- apps/web/src/lib/contrast.test.ts
pnpm test:e2e tests/e2e/chat-history.spec.ts
```
Expected: all pass.

- [ ] **Step 6: Live visual check**

With web/worker running, screenshot `/` in dark and light themes at 1440×900 and 390×844; confirm the dropdown opens, list scrolls internally, page height equals viewport height and mobile flyout stays in bounds.

- [ ] **Step 7: Full suite and commit**

Run `pnpm test`, `pnpm build`, `pnpm test:e2e`, then:
```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/components/chat-workspace.tsx apps/web/src/app/globals.css tests/e2e/chat-history.spec.ts
git commit -m "feat: put chat history in a scrollable sidebar dropdown"
```
