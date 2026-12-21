# Chat History Dropdown Design

**Date:** 2026-12-21
**Status:** Awaiting approval

## Intent and why

The chat sidebar currently renders every conversation in an unbounded list. With many chats the sidebar grows taller than the viewport, which stretches the whole page and makes the main window scroll. The sidebar history should be a bounded, scrollable dropdown so the chat workspace stays fixed to the viewport height.

## Goals

- Keep the chat workspace and sidebar at `100dvh`; conversation history must never make the page itself scroll.
- Replace the always-open Recent list with a `Recent chats (N)` dropdown in the sidebar.
- Opening the dropdown reveals the existing search box and conversation list inside a bounded scroll area.
- Selecting a conversation opens it and closes the dropdown; Escape closes the dropdown and returns focus to the toggle.
- Keep existing conversation behavior, search, active-run dot, empty states and sidebar workspace links.
- Preserve the compact mobile rail without horizontal overflow.

## Non-goals

- No API, database or worker changes.
- No chat pagination or server-side conversation search changes.
- No redesign of the chat message panel, composer or workspace shell.
- No change to other workspaces.

## Approaches

- **A — Scrollable dropdown in the sidebar (chosen):** replace the Recent label/list block with a disclosure button and a panel containing the search input and scrollable list. The sidebar flex column reserves remaining height between the composer trigger and bottom workspace links, so the list scrolls internally. Minimal change, keeps chat navigation where users expect it.
- **B — Header dropdown picker:** move chat selection into a combobox in the chat header. Frees sidebar width but moves a core navigation pattern and changes mobile behavior more substantially. Not chosen.
- **C — Always-open scrollable list:** cap the existing list with `overflow-y: auto` and fix the page height. Simplest, but does not provide the requested dropdown. Not chosen.

## Design

- In `apps/web/src/components/chat-workspace.tsx`, replace the static `RECENT` label, search input and conversation nav with a sidebar disclosure:
  - Toggle button labelled `Recent chats (<count>)`, with `aria-expanded` and `aria-controls`; shows a chevron and active count/search count.
  - Panel hidden when closed; when open contains the existing `Search conversations` input and `Conversations` nav with the same conversation buttons, search results, empty messages and active dot.
  - Selecting a conversation calls the existing open handler and closes the panel.
  - Escape closes the panel and focuses the toggle. The toggle remains usable by keyboard.
- In `apps/web/src/app/globals.css`:
  - Constrain `.workspace` and `.sidebar` to `height: 100dvh` with `overflow: hidden`; keep `.chat-panel` at `height: 100dvh`.
  - Lay out the sidebar as a flex column: brand and New chat fixed, chat disclosure flexes to fill available height when open (`min-height: 0`), bottom workspace links stay pinned.
  - The conversation list is the scroll container (`overflow-y: auto`, `min-height: 0`) so long histories scroll internally; the page does not scroll.
  - At `<=720px`, keep the compact icon rail: the toggle is icon-sized with an accessible label, and the open panel is a viewport-height-limited flyout to the right of the rail so it remains usable without widening the page.
- Tokens only; no raw hex colours; preserve focus-visible and reduced-motion behavior.

## Verification

- Playwright E2E coverage for: collapsed default, open/close toggle, count, search filtering, selecting a conversation closes the dropdown, Escape restores focus, internal list scroll with many conversations, and `document.documentElement.scrollHeight <= window.innerHeight + 1` at desktop and 390 px.
- Existing suite: `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:e2e`, plus contrast test for CSS token rules.
- Live visual check of `/` in dark and light themes.
