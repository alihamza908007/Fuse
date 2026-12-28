# Phase 7 — Product Polish Report

**Verified:** 2026-12-24
**Implementation status:** Phase 7 product-polish scope is implemented and verified on `main` with no Prisma migration. The existing `fuse` and isolated `fuse_test` databases remain on the Phase 6 schema.

## Delivered

### Design tokens, theme and guards

- `apps/web/src/lib/contrast.ts` and `contrast.test.ts`: token-block parser, WCAG contrast ratio helper and automated checks that both themes define every semantic colour token, meet AA (≥4.5:1) across primary, secondary, muted and faint text on background, surface, raised, inset and hover surfaces, accent/status combinations on their soft backgrounds, and contain no raw hex colours outside the `:root` / `[data-theme="light"]` token blocks. Light `--text-faint` was darkened to `#5A6270` so all faint-text surface pairs pass.
- `apps/web/src/app/globals.css`: semantic dark and light palettes (`--bg`, surfaces, borders, text tiers, accent, status soft/border tones, focus ring, overlay), radius/motion/font tokens, `color-scheme` per theme, `.skip-link`, token-only styling for all existing and new screens, and reduced-motion overrides.
- Persistent theme: `lib/theme.ts`, `lib/theme-client.ts`, `lib/ui-events.ts`, `components/theme-control.tsx` and an inline init script in `app/layout.tsx`. Preference is stored under `fuse-theme` (`dark | light | system`), defaults to system, resolves safely when storage or `matchMedia` is unavailable, applies before paint to avoid flashing and reacts to system theme changes. The radiogroup supports roving tabindex with Arrow, Home and End keys.

### Shared shell, navigation and command palette

- `lib/navigation.ts` defines the ordered 9-item primary navigation (`NAV_ITEMS`).
- `components/site-header.tsx` renders the primary nav with an accessible label, `aria-current` for the active route, a mobile drawer (Menu button, `aria-expanded`/`aria-controls`, main content marked `inert` while open, Escape closes and returns focus, closes on navigation), the command-palette trigger and compact theme control.
- `components/app-shell.tsx` provides one skip link, shared header, a single `<main id="main" tabIndex={-1}>` landmark and the palette; nine workspaces use it (Command Center, Automation, Memory, MCP, Models, Settings, Setup, Skills, Tasks). Chat keeps its dedicated sidebar but shares tokens, theme control, palette and skip link.
- `lib/command-palette.ts` and `components/command-palette.tsx`: ⌘K / Ctrl+K navigation palette with a labelled dialog, combobox and listbox; filtering, arrow/Enter/Escape/backdrop handling, Tab/Shift+Tab focus trap, focus restore, scroll lock, IME-composition guard and typing guard so shortcuts and keys do not hijack chat or search inputs. Actions are navigation/safe actions only.

### Chat

- `?conversation=<id>` deep links (guarded to ids ≤100 characters), Models and Settings sidebar links, and shared theme/palette controls.
- `components/chat-workspace.tsx` renders the sidebar `Recent chats (N)` disclosure with `aria-expanded`/`aria-controls`, an internally scrolling history panel, search, Escape close with focus restore and a mobile flyout bounded by the viewport.
- Opening a conversation with an active run attaches to that run's SSE stream and updates when it finishes, so Command Center's composer reliably shows the assistant reply after navigation. Switching away or creating a new conversation clears busy/run/stream state and ignores stale SSE events with an `active` guard; missing conversations show a 404-specific notice.
- Short viewports keep the sidebar reachable: the sidebar scrolls vertically, the history panel keeps a usable minimum height and the side links scroll independently.
- Long conversation titles are clipped inside the sidebar instead of spilling into the chat panel.

### Models

- `packages/ollama`: `listRunning` for `/api/ps`, `OllamaPsResponseSchema`, strict `expires_at` timestamp/calendar validation, `parseOllamaPsResponse` and exported running-model types. Strict timestamp parsing accepts valid RFC3339 low years (`0000`–`0099`) and numeric zone offsets without rejecting the response.
- `packages/contracts/src/roles.ts` (exported as `@fuse/contracts/roles`): shared `MODEL_ROLE_NAMES`, role labels, required capability map and `supportsRoleCapabilities`; consumed by the contracts schema, database repository, model test/roles routes, Setup and Model Manager instead of duplicated maps.
- `apps/web/src/lib/model-health.ts`: memory-pressure classification, large-model warnings and non-mutating `sortInstalledModels` (tool-capable first, then locale name).
- `GET /api/v1/models/ps` returns running models, totals, system memory, pressure and warnings, with sanitized failures; `POST /api/v1/models/test` runs a bounded smoke request (15 s timeout/abort, reply trimmed to 200 characters), accepts exactly one role or model, checks role enablement/compatibility, returns 422 `MODEL_NOT_FOUND` for missing models, and maps timeout, Ollama-offline, database and generic failures without leaking endpoint/config values. `PUT /api/v1/models/roles` validates strict single-or-multi-role payloads, saves and audits only supplied roles, rejects enabled incompatible assignments with `MODEL_CAPABILITY_MISMATCH`, allows disabled incompatible assignments, and maps invalid payloads/cross-origin/failures to sanitized `INVALID_ROLES`/`CROSS_ORIGIN`/`ROLE_SAVE_FAILED`.
- `/models` page and `components/model-manager.tsx`: Connection, Installed models, Running models (memory pressure), Model roles and Test request sections with independent loading/error/empty states via shared `ui-states`; installed models sorted tool-capable first then name; missing-role chat-only warning; incompatible assignment options flagged; each role has an enabled toggle, compatible select and per-role save with role-scoped success/error feedback; Setup sends only the accepted `{ role, modelName, enabled }` payload fields.

### Settings

- `PROACTIVITY_QUIET_HOURS_KEY` is exported from `@fuse/memory` and used by the quiet-hours getter/setter and existing quiet-hours audit route instead of repeated literals.
- `apps/web/src/lib/settings.ts`: settings aggregate returning directories, environment limits (including sanitized `ollamaEndpoint` origin label, never raw `ollamaBaseUrl`/credentials/path/query), approved roots, quiet hours, dream schedule, latest/active dream run summaries, and `updatedAt` (latest stored setting row timestamp or null) with ISO date serialization. `sanitizeOllamaEndpoint` reduces valid HTTP(S) URLs to origin and returns `"Configured endpoint"` for malformed/non-HTTP values. Approved roots are built from database metadata only (no web filesystem probing) and sorted by label.
- `GET /api/v1/settings`: aggregate settings response without raw endpoint/secrets; failures return a sanitized 503.
- `PATCH /api/v1/settings`: same-origin protected; strict Zod validation for quiet hours and dream schedule (at least one field); validation fails before any write with 422 `INVALID_SETTINGS` and the exact message. Setting upserts and audit records (`proactivity_quiet_hours_updated` / `proactivity.quietHours`, `memory_dream_schedule_updated` / `memory.dream.schedule`, `actor: "user"`, `targetType: "app_setting"`, metadata = saved value) commit in one `db.$transaction`; write/transaction failures return 503 `SETTINGS_UNAVAILABLE`. If the commit succeeds but the aggregate reload fails, the route returns 200 `{ saved, warning }` with the committed subset and a refresh warning.
- `GET /api/v1/settings/roots`: read-only approved-root metadata. `POST /api/v1/settings/roots` is not implemented (deferred).
- `/settings` page and `components/settings-workspace.tsx`: Directories, Approved roots metadata table, Agent limits (read-only env values with "Ollama endpoint"), Quiet hours form, Dream schedule form with latest/active run status and a Models link card; shared `LoadingBlock`/`ErrorNotice`/`EmptyState`. Directory readiness/initialisation links to Setup. Saving one form refreshes only its own inputs so unsaved edits in the other form are preserved, and a `{ saved, warning }` response applies only that form's saved values and shows the warning.

### Command Center and shared states

- `components/ui-states.tsx`: shared `LoadingBlock`, `EmptyState`, `ErrorNotice`, `PartialNotice` and `Badge` components with token-only styling, adopted by Command Center, Model Manager and Settings workspace.
- Rewritten `components/command-center.tsx` with sections: Command Center greeting/date, Ask FUSE composer, System health (Database, Ollama, Worker, Memory directory, Workspace, Installed models, Memory files, missing-role warning), Active tasks, Reminders, Notifications (mark-read mutation with inline alert, per-item pending state, error cleared on retry/success, concurrent marking supported), Recent memory activity (memory count, dream state, audit list) and Quick actions.
- Every source loads independently inside its own error boundary/state, polls every 10 s while visible and refreshes on visibility change. The composer creates a conversation, posts the message and navigates to `/?conversation=<id>`; partial failure keeps the created-conversation link. Automated tests cover the composer success/partial-failure paths, per-section failure isolation, mark-read error/retry, polling and visibility refresh.

### Accessibility, states and E2E

- One `<main id="main">` per workspace, one `<h1>` per page, labelled navigation/sections, named interactive controls, `aria-current`, status/alerts and disabled pending buttons.
- Global `:focus-visible` now covers buttons, links, inputs, selects and textareas with `--focus-ring` and offset; palette focus-trap/restore is verified, the mobile drawer marks main content `inert` and restores focus on Escape, and reduced-motion covers new transitions.
- `tests/e2e/shell.spec.ts` extended with Models/Settings link assertions; `tests/e2e/phase7.spec.ts` adds palette navigation, typing guard, focus trap/restore, theme persistence/radiogroup keyboard navigation, `/models` and `/settings` rendering, settings sanitized endpoint display, form-state preservation and refresh-warning handling, installed-model sorting and per-role enabled-toggle/save payloads, role-scoped save errors, Command Center sections/failure isolation/composer/polling/mark-read retry, mobile drawer `inert`, 390 px no-overflow checks (with chat bounding boxes) and skip-link focus; `tests/e2e/chat-history.spec.ts` adds dropdown internal scroll, search, Escape focus restore, mobile flyout bounds, short-landscape layout, deep-link streaming, stale-run switching, new-chat run reset and 404 notice.

## Review corrections folded in

- `--text-faint` (and secondary/muted) contrast pairs are required across background, surface, raised, inset and hover tiers in both themes and covered by `contrast.test.ts`.
- Ollama `/api/ps` `expires_at` validation is strict (timestamp and calendar validity; malformed payloads fail cleanly).
- Approved roots are DB metadata only; the web layer never probes the filesystem for roots.
- Command palette traps Tab/Shift+Tab inside the dialog and has dedicated E2E coverage for typing guard and focus restoration.
- Settings PATCH validates everything before writing and commits both setting rows and audit events in one transaction, with no silent write/audit failure; write failures return a sanitized 503, and post-commit reload failures return 200 `{ saved, warning }` instead of losing committed-save feedback.
- Settings/roots failures return sanitized errors instead of unhandled exceptions; settings never exposes the raw Ollama base URL or secrets.

## Review follow-up fixes

- Fixed the active-run transition leak in `chat-workspace.tsx`: `openConversation` always resets busy/run/stream state to the target conversation's active run, `createConversation` clears run state, and SSE handlers ignore events after cleanup.
- Fixed the 404 deep-link notice, short-viewport sidebar clipping (desktop and mobile), settings form-state overwrite, theme radiogroup keyboard behavior and mobile drawer background inerting.
- Fixed Command Center mark-read error semantics (alert, cleared on retry/success, per-item pending state) and Ollama strict timestamp handling for RFC3339 low years and numeric offsets.
- Fixed integration test audit cleanup in `tests/integration/settings-api.test.ts` so settings tests are order-independent; dream-schedule and proactivity-notification integration suites also clean up their audit rows.
- Fixed the settings API secret leak: removed raw `ollamaBaseUrl` from the aggregate and replaced it with origin-only `ollamaEndpoint` plus `updatedAt`; settings PATCH now returns `{ saved, warning }` on post-commit reload failure and the UI handles it without overwriting the aggregate.
- Fixed model-role UX/API drift: shared role names/labels/capabilities moved to `@fuse/contracts/roles`; `PUT /api/v1/models/roles` strictly validates unique roles, saves/audits only supplied roles and is covered by a new route test suite; `/models` sorts installed models tool-first and provides independent per-role enabled toggles and saves with scoped feedback; Setup sends only the accepted role fields; model test missing-model returns 422 per spec.
- Expanded contrast coverage and corrected light `--text-faint` so faint/muted text passes AA on inset/hover surfaces too.
- Added regression coverage for every finding above and reconciled this report, spec and plan with the implemented contracts and final verification counts.

## Post-implementation live fixes

- During live verification, the Command Center composer could race the worker: the deep link opened the conversation with only the user message and never updated once the assistant reply was saved. `openConversation` now reads the latest run from the conversation response and subscribes to `/api/v1/runs/:id/events` when the conversation is active; the live check then showed the reply in ~2 s.
- The light-theme visual review showed long conversation titles spilling past the chat sidebar; `.conversation-link`/`.conversation-title` now shrink and ellipsize within the sidebar.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects (2026-12-24) |
| `pnpm test` | Passed: 71 files, 376 tests (2026-12-24) |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 23 files, 186 tests (2026-12-24) |
| `pnpm build` (web) | Passed; routes include `/models`, `/settings`, `/command-center` and all existing routes (2026-12-24) |
| `pnpm test:e2e` | Passed: 35 tests (6 shell + 20 Phase 7 + 9 chat-history) (2026-12-24) |
| Migrations | None added or required |

## Live checks

Local Postgres (Docker `infra/compose.yaml`), Ollama, `pnpm dev` web and worker were running on `127.0.0.1:3210`:

- Screenshot/overflow review of `/`, `/command-center`, `/models`, `/settings`, `/tasks`, `/memory`, `/skills`, `/mcp`, `/automation`, `/setup` in dark and light themes at 1440×900, plus 390×844 overflow checks for every route: zero console errors, zero failed responses, zero horizontal overflow, and theme attribute matched the stored preference.
- Chat regression: sent a message and received the expected reply; cancelled a 1500-word request and the composer returned idle in ~0.5 s with no assistant message saved.
- Command Center → Ask FUSE → chat: navigated to `/?conversation=<id>` and displayed the assistant reply (`CommandCenter-QA3`) in ~2 s with no console errors.
- Settings round-trip: saved quiet hours through the UI, got the success status, re-fetched `/api/v1/settings` with the saved values, and confirmed the `proactivity_quiet_hours_updated` / `app_setting` audit event in `/api/v1/status`.
- Model test: `mimo-v2.6:latest` returned `OK` in ~6.2 s through the UI. Offline handling was verified in the UI by returning the sanitized 503 `OLLAMA_OFFLINE` response and seeing the error alert; route/unit tests cover the real Ollama-offline mapping.
- Mobile drawer opened from the Menu button, navigated to Settings and closed; palette Escape closed the dialog and restored focus to the Command palette trigger.
- Focus/contrast spot checks via E2E: Tab reaches the skip link and Enter focuses `#main`; palette Tab/Shift+Tab stays inside the dialog; theme survives reload.

## Deviations and deferred items

- `POST /api/v1/settings/roots` (arbitrary approved-root creation) deferred to Phase 8 with its own security design; Settings lists roots read-only from DB metadata and links to Setup. Completed in Phase 8 (see `docs/phase-reports/phase-8.md`).
- Backup/restore endpoints and UI deferred to Phase 8. Completed in Phase 8 (see `docs/phase-reports/phase-8.md`).
- Full icon-rail shell for chat deferred; chat keeps its sidebar.
- Phosphor icons and web-font loading deferred (offline-first, no new dependency); existing glyph/symbol approach retained.
- Native macOS notifications and new proactivity features remain out of scope; env values are read-only in Settings.
- No Prisma migration was added.

## Known limitations

- Approved roots appear from existing database rows only; an empty database shows an empty list and no web filesystem probing occurs.
- Model offline behavior was live-checked through the UI with a simulated 503; the real local Ollama service was not stopped during the run (route/unit tests cover the real offline path).
- Chat deep-link following attaches to the latest active run and resets cleanly when switching or creating a conversation. If the SSE connection is interrupted, the existing notice is shown and the conversation remains saved.
- Unit tests run in Node without jsdom; client interaction behavior is covered by Playwright E2E and live checks, while server/API behavior is covered by Vitest unit and integration tests.
- Local model latency varies with model load (the first cold chat reply was slow to load; subsequent replies and the smoke test completed in seconds). The 15 s timeout applies to the `/api/v1/models/test` smoke request, not normal chat runs.
- The short-landscape layout check covers 844×390; the chat sidebar and side links scroll for shorter constraints.
- `pnpm lint` still reports the pre-existing repository baseline (40 errors) unrelated to Phase 7; typecheck, unit, integration, build and E2E gates are clean.

## New automated coverage

- `contrast.test.ts`: both themes' token presence, AA contrast across primary/secondary/muted/faint text on all surface tiers, accent/status soft-background pairs, no raw hex outside token blocks, reduced-motion override.
- `theme.test.ts`, `navigation.test.ts`, `command-palette.test.ts`: theme parsing/resolution, ordered nav items, command filtering/commands.
- Ollama tests for `/api/ps` parsing and strict `expires_at` validation (including low-year RFC3339 timestamps and numeric zone offsets); `model-health.test.ts` pressure/warnings and installed-model sorting; route tests for `/api/v1/models/ps`, `/api/v1/models/test` (roles, validation, 422 missing model `MODEL_NOT_FOUND`, timeout, offline/database/generic error mapping) and the new `/api/v1/models/roles` suite (GET, single-role save/audit, disabled/enabled incompatible assignments, invalid/duplicate/empty payloads, cross-origin, sanitized 503).
- `settings.test.ts` (DB metadata-only roots, label sort, endpoint sanitization); route tests for `GET/PATCH /api/v1/settings` (sanitized endpoint/`updatedAt`, transactional writes, validation, 503, post-commit `{ saved, warning }`) and `GET /api/v1/settings/roots`; `tests/integration/settings-api.test.ts` for real Postgres atomic writes, audits, invalid-input no-write behavior, roots filtering, metadata fields and order-independent cleanup (503/post-commit paths are route-unit tested, not integration-tested).
- `tests/e2e/phase7.spec.ts` and updated `tests/e2e/shell.spec.ts` for shell navigation, palette behavior, theme persistence and keyboard radiogroup, models/settings/command center sections, settings sanitized endpoint/form preservation/refresh-warning, model sorting and per-role save/toggle/error feedback, Command Center failure isolation/composer/polling/mark-read retry, mobile drawer `inert`/no-overflow and skip link.
- `tests/e2e/chat-history.spec.ts`: dropdown disclosure, internal scroll/search/Escape/mobile bounds, short-landscape layout, deep-link active-run streaming, stale-run switching, new-chat run reset and 404 notice.

## Safeguards in force

- All colours come from semantic tokens; the contrast test blocks raw hex literals and enforces AA pairs in both themes.
- Theme init script handles corrupt/absent storage, storage exceptions and missing `matchMedia` with a safe fallback.
- Command palette performs navigation and safe actions only; no destructive mutations, and it ignores shortcut/keys while typing or composing.
- Settings PATCH validates every field before writing, writes setting rows and audit records atomically, returns sanitized 503s on write failure, and returns 200 `{ saved, warning }` if the post-commit aggregate reload fails.
- Settings API exposes only a sanitized origin-only Ollama endpoint label; raw `OLLAMA_BASE_URL` values, credentials, paths and query strings are never returned.
- Model role capabilities/labels come from one shared `@fuse/contracts/roles` module; role mutations validate strict payloads, audit only supplied roles, and reject enabled incompatible assignments.
- Approved roots are read from database metadata only; no new filesystem probing was added to the web layer.
- Model test is origin-protected, bounded by a 15 s timeout/abort, accepts one role or model, returns 422 `MODEL_NOT_FOUND` for missing models per spec, and returns sanitized errors without base URL/config leakage.
- Existing chat cancellation, permission, audit, skill and MCP guarantees remain intact.

## Exact commands run

```bash
pnpm db:up
pnpm typecheck
pnpm test
set -a && source .env && set +a
DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:integration
pnpm build
pnpm test:e2e
```

Live checks additionally ran `pnpm dev` (web + worker) with local Ollama and Postgres at `127.0.0.1:3210`, using Playwright scripts for screenshots, overflow/console/network checks and the live composer/settings/model/cancel flows.

## Commit status

Phase 7 design/plan and implementation are committed on `main`, from `5225a4e` (design/plan) through `7e8467d`, `513e65d`, `2beb6a6`, `d81787d`, `85b7809`, `64f89f2`, `a678f2b`, `45ebf92`, `4f8b5fb`, `9afd64c`, `1531f2c`, `6523e14`, `b8594b3` (live-fix), `d7aba6f`/`6b29bef` (chat dropdown design/plan) and `fcdc8bb` (chat dropdown implementation). This 2026-12-24 review-fix pass and report/spec/plan reconciliation are committed on top.

## Follow-up (2026-12-28): grouped chat sidebar and actions

- The chat sidebar now supports folder-style groups: chats can be moved between named groups or **Ungrouped** from each chat's actions menu, groups can be created, renamed, collapsed and deleted, and search remains flat across all chats.
- Deleting a group moves its chats to **Ungrouped** atomically and never deletes chats. Deleting a chat or group requires confirmation; deleting a chat with an active run is refused with a sanitized `CONVERSATION_ACTIVE` notice, and deleting the selected chat resets the workspace and clears the `?conversation=` deep link.
- Covered by `tests/integration/chat-groups-api.test.ts` and `tests/e2e/chat-groups.spec.ts` (desktop/mobile layout bounds, grouped search, move/rename/delete flows, active-run refusal and inactive chat deletion).
