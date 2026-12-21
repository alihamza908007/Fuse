# Phase 7 — Product Polish Report

**Verified:** 2026-12-21
**Implementation status:** Phase 7 product-polish scope is implemented and verified on `main` with no Prisma migration. The existing `fuse` and isolated `fuse_test` databases remain on the Phase 6 schema.

## Delivered

### Design tokens, theme and guards

- `apps/web/src/lib/contrast.ts` and `contrast.test.ts`: token-block parser, WCAG contrast ratio helper and automated checks that both themes define every semantic colour token, meet AA (≥4.5:1) on all checked text/background pairs (including `--text-faint` on background, surface and raised) and contain no raw hex colours outside the `:root` / `[data-theme="light"]` token blocks.
- `apps/web/src/app/globals.css`: semantic dark and light palettes (`--bg`, surfaces, borders, text tiers, accent, status soft/border tones, focus ring, overlay), radius/motion/font tokens, `color-scheme` per theme, `.skip-link`, token-only styling for all existing and new screens, and reduced-motion overrides.
- Persistent theme: `lib/theme.ts`, `lib/theme-client.ts`, `lib/ui-events.ts`, `components/theme-control.tsx` and an inline init script in `app/layout.tsx`. Preference is stored under `fuse-theme` (`dark | light | system`), defaults to system, resolves safely when storage or `matchMedia` is unavailable, applies before paint to avoid flashing and reacts to system theme changes.

### Shared shell, navigation and command palette

- `lib/navigation.ts` defines the ordered 9-item primary navigation (`NAV_ITEMS`).
- `components/site-header.tsx` renders the primary nav with an accessible label, `aria-current` for the active route, a mobile drawer (Menu button, `aria-expanded`/`aria-controls`, Escape closes and returns focus, closes on navigation), the command-palette trigger and compact theme control.
- `components/app-shell.tsx` provides one skip link, shared header, a single `<main id="main" tabIndex={-1}>` landmark and the palette; seven workspaces use it. Chat keeps its dedicated sidebar but shares tokens, theme control, palette and skip link.
- `lib/command-palette.ts` and `components/command-palette.tsx`: ⌘K / Ctrl+K navigation palette with a labelled dialog, combobox and listbox; filtering, arrow/Enter/Escape/backdrop handling, Tab/Shift+Tab focus trap, focus restore, scroll lock, IME-composition guard and typing guard so shortcuts and keys do not hijack chat or search inputs. Actions are navigation/safe actions only.

### Chat

- `?conversation=<id>` deep links (guarded to ids ≤100 characters), Models and Settings sidebar links, and shared theme/palette controls.
- Opening a conversation with an active run now attaches to that run's SSE stream and updates when it finishes, so Command Center's composer reliably shows the assistant reply after navigation.
- Long conversation titles are clipped inside the sidebar instead of spilling into the chat panel.

### Models

- `packages/ollama`: `listRunning` for `/api/ps`, `OllamaPsResponseSchema`, strict `expires_at` timestamp/calendar validation, `parseOllamaPsResponse` and exported running-model types.
- `apps/web/src/lib/model-health.ts`: shared capability maps, role-compatibility and memory-pressure helpers.
- `GET /api/v1/models/ps` returns installed/running/model-role/health data with sanitized failures; `POST /api/v1/models/test` runs a bounded smoke request (15 s timeout/abort, reply trimmed to 200 characters), accepts exactly one role or model, checks role enablement/compatibility, and maps missing-model, timeout, Ollama-offline and generic failures without leaking endpoint/config values.
- `/models` page and `components/model-manager.tsx`: Connection, Installed models, Running models (memory pressure), Model roles and Test request sections with independent loading/error/empty states, missing-role chat-only warning, incompatible assignment options, transactional role save and test-request output.

### Settings

- `PROACTIVITY_QUIET_HOURS_KEY` is exported from `@fuse/memory` and used by the quiet-hours getter/setter and existing quiet-hours audit route instead of repeated literals.
- `apps/web/src/lib/settings.ts`: settings aggregate returning directories, environment limits, approved roots, quiet hours, dream schedule, latest scheduled dream run and active dream run with ISO date serialization. Approved roots are built from database metadata only (no web filesystem probing) and sorted by label.
- `GET /api/v1/settings`: aggregate settings response; failures return a sanitized 503.
- `PATCH /api/v1/settings`: same-origin protected; strict Zod validation for quiet hours and dream schedule (at least one field); validation fails before any write with 422 `INVALID_SETTINGS` and the exact message. Setting upserts and audit records (`proactivity_quiet_hours_updated` / `proactivity.quietHours`, `memory_dream_schedule_updated` / `memory.dream.schedule`, `actor: "user"`, `targetType: "app_setting"`, metadata = saved value) commit in one `db.$transaction`; failures return 503 `SETTINGS_UNAVAILABLE`.
- `GET /api/v1/settings/roots`: read-only approved-root metadata. `POST /api/v1/settings/roots` is not implemented (deferred).
- `/settings` page and `components/settings-workspace.tsx`: Directories, Approved roots metadata table, Agent limits (read-only env values), Quiet hours form, Dream schedule form with latest/active run status and a Models link card. Directory readiness/initialisation links to Setup.

### Command Center and shared states

- `components/ui-states.tsx`: shared `LoadingBlock`, `EmptyState`, `ErrorNotice`, `PartialNotice` and `Badge` components with token-only styling.
- Rewritten `components/command-center.tsx` with sections: Command Center greeting/date, Ask FUSE composer, System health (Database, Ollama, Worker, Memory directory, Workspace, Installed models, Memory files, missing-role warning), Active tasks, Reminders, Notifications (mark-read mutation with inline error), Recent memory activity (memory count, dream state, audit list) and Quick actions.
- Every source loads independently inside its own error boundary/state, polls every 10 s while visible and refreshes on visibility change. The composer creates a conversation, posts the message and navigates to `/?conversation=<id>`, where the deep link/reply flow is covered.

### Accessibility, states and E2E

- One `<main id="main">` per workspace, one `<h1>` per page, labelled navigation/sections, named interactive controls, `aria-current`, status/alerts and disabled pending buttons.
- Global `:focus-visible` now covers buttons, links, inputs, selects and textareas with `--focus-ring` and offset; focus-trap/restore behavior verified for the palette and mobile drawer; reduced-motion covers new transitions.
- `tests/e2e/shell.spec.ts` extended with Models/Settings link assertions; `tests/e2e/phase7.spec.ts` adds palette navigation, typing guard, focus trap/restore, theme persistence, `/models`, `/settings`, Command Center sections, mobile drawer, 390 px no-overflow checks and skip-link focus.

## Review corrections folded in

- `--text-faint` contrast pairs are required in both themes and covered by `contrast.test.ts`.
- Ollama `/api/ps` `expires_at` validation is strict (timestamp and calendar validity; malformed payloads fail cleanly).
- Approved roots are DB metadata only; the web layer never probes the filesystem for roots.
- Command palette traps Tab/Shift+Tab inside the dialog and has dedicated E2E coverage for typing guard and focus restoration.
- Settings PATCH validates everything before writing and commits both setting rows and audit events in one transaction, with no silent failure; failure returns a sanitized 503.
- Settings/roots failures return 503 instead of unhandled errors.

## Post-implementation live fixes

- During live verification, the Command Center composer could race the worker: the deep link opened the conversation with only the user message and never updated once the assistant reply was saved. `openConversation` now reads the latest run from the conversation response and subscribes to `/api/v1/runs/:id/events` when the conversation is active; the live check then showed the reply in ~2 s.
- The light-theme visual review showed long conversation titles spilling past the chat sidebar; `.conversation-link`/`.conversation-title` now shrink and ellipsize within the sidebar.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 70 files, 362 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 23 files, 186 tests |
| `pnpm build` (web) | Passed; routes include `/models`, `/settings`, `/command-center` and all existing routes |
| `pnpm test:e2e` | Passed: 16 tests (6 shell + 10 Phase 7) |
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

- `POST /api/v1/settings/roots` (arbitrary approved-root creation) deferred to Phase 8 with its own security design; Settings lists roots read-only from DB metadata and links to Setup.
- Backup/restore endpoints and UI deferred to Phase 8.
- Full icon-rail shell for chat deferred; chat keeps its sidebar.
- Phosphor icons and web-font loading deferred (offline-first, no new dependency); existing glyph/symbol approach retained.
- Native macOS notifications and new proactivity features remain out of scope; env values are read-only in Settings.
- No Prisma migration was added.

## Known limitations

- Approved roots appear from existing database rows only; an empty database shows an empty list and no web filesystem probing occurs.
- Model offline behavior was live-checked through the UI with a simulated 503; the real local Ollama service was not stopped during the run (route/unit tests cover the real offline path).
- Chat deep-link following attaches to the latest active run. If the SSE connection is interrupted, the existing notice is shown and the conversation remains saved.
- Unit tests run in Node without jsdom; client interaction behavior is covered by Playwright E2E and live checks, while server/API behavior is covered by Vitest unit and integration tests.
- Local model latency varies with model load (the first cold chat reply was slow to load; subsequent replies and the smoke test completed in seconds). The 15 s timeout applies to the `/api/v1/models/test` smoke request, not normal chat runs.

## New automated coverage

- `contrast.test.ts`: both themes' token presence, AA contrast pairs, no raw hex outside token blocks, reduced-motion override.
- `theme.test.ts`, `navigation.test.ts`, `command-palette.test.ts`: theme parsing/resolution, ordered nav items, command filtering/commands.
- Ollama tests for `/api/ps` parsing and strict `expires_at` validation; `model-health.test.ts`; route tests for `/api/v1/models/ps` and `/api/v1/models/test` (roles, validation, timeout, offline/not-found/generic error mapping).
- `settings.test.ts` (DB metadata-only roots and label sort); route tests for `GET/PATCH /api/v1/settings` and `GET /api/v1/settings/roots`; `tests/integration/settings-api.test.ts` for transactional writes, audits, invalid-input no-write behavior, roots filtering and 503 paths.
- `tests/e2e/phase7.spec.ts` and updated `tests/e2e/shell.spec.ts` for shell navigation, palette behavior, theme persistence, models/settings/command center sections, mobile drawer/no-overflow and skip link.

## Safeguards in force

- All colours come from semantic tokens; the contrast test blocks raw hex literals and enforces AA pairs in both themes.
- Theme init script handles corrupt/absent storage, storage exceptions and missing `matchMedia` with a safe fallback.
- Command palette performs navigation and safe actions only; no destructive mutations, and it ignores shortcut/keys while typing or composing.
- Settings PATCH validates every field before writing, writes setting rows and audit records atomically, and returns sanitized 503s on failure.
- Approved roots are read from database metadata only; no new filesystem probing was added to the web layer.
- Model test is origin-protected, bounded by a 15 s timeout/abort, accepts one role or model, and returns sanitized errors without base URL/config leakage.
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

Phase 7 design/plan and implementation are committed on `main`, from `5225a4e` (design/plan) through `7e8467d`, `513e65d`, `2beb6a6`, `d81787d`, `85b7809`, `64f89f2`, `a678f2b`, `45ebf92`, `4f8b5fb`, `9afd64c`, `1531f2c`, `6523e14` and `b8594b3` (live-fix), with this report committed on top.
