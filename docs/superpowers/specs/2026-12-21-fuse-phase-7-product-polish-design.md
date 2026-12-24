# FUSE Phase 7 — Product Polish Design

**Date:** 2026-12-21
**Status:** Draft awaiting approval
**Spec basis:** `docs/superpowers/specs/2026-12-07-fuse-design.md` §15 (UI and visual direction), §14 (API surface, models/settings), §19 (Phase 7), §20.15
**Plan:** to be written after this document is approved

**Governing principle:** polish must make real state legible, not decorate it. Every new surface reads live local state, says plainly when something is unavailable, and never invents data. No fake metrics, no placeholder counts, no theme change that breaks existing workflows.

## 1. Intent and why

Phases 1–6 delivered the durable product: memory, conversations, tasks, dreaming, proactivity, skills and MCP. Three surfaces named in the design are still incomplete or missing:

- **Command Center** is currently a readiness card grid plus an audit list. It has no composer, no active tasks, no reminders, no notifications, and no memory activity.
- **Model Management** does not exist as a screen; role assignment lives in Setup, memory pressure and test requests are absent.
- **Settings** does not exist; directory paths, approved roots, env limits, quiet hours and dream schedule are scattered across Setup and Automation.

At the same time the UI accumulated hard-coded dark colours (about 140 distinct hex values in `globals.css`), a header that wraps awkwardly on narrow screens, no light theme, no keyboard command palette, and inconsistent loading/error/empty states.

Success looks like: a user opens FUSE in light mode on a phone-sized window, navigates with ⌘K, sees an honest Command Center with their greeting, a composer that starts a real conversation, live health, active tasks, reminders, notifications and recent memory activity; opens `/models` to inspect installed models, running memory pressure and roles, and runs a bounded test request; opens `/settings` to see directories, approved roots, read-only env limits, quiet hours and dream schedule, and edits the two mutable settings with audit records. Existing chat/tasks/memory/skills/MCP flows keep working unchanged.

Anti-goal (failure even if it technically works): a light theme that leaves dark panels and unreadable contrast, a new shell that slows or breaks the chat workspace, a palette that fires destructive actions, a model test that can hang the web process or ignore cancellation, or a Settings page that pretends env-configured paths are editable.

## 2. Goals

1. Establish a semantic design-token layer in `globals.css` (dark + light) and migrate every colour literal to tokens so both themes are coherent.
2. Add a persisted theme preference (dark / light / system) with no flash on first paint and a header toggle.
3. Add a shared responsive workspace shell: header with primary navigation, mobile drawer, palette trigger, theme control, skip link and consistent `main` landmark, for all non-chat workspaces. Chat keeps its dedicated sidebar but shares tokens, palette, theme and skip link.
4. Add an accessible command palette (⌘K / Ctrl+K) for navigation and safe quick actions.
5. Complete Command Center: time-aware greeting, composer that creates a real conversation and opens it in chat, service health, missing-role warning, active tasks, active reminders, unread notifications, recent memory activity, quick actions.
6. Add Model Management at `/models`: Ollama connection, installed models with capabilities/context/parameters, running models and memory pressure from a new `/api/v1/models/ps`, role assignment with validation warnings, and a bounded test request via `/api/v1/models/test`.
7. Add Settings at `/settings`: memory and workspace directories, approved roots, read-only environment limits, quiet hours, dream schedule, and links to model roles. Mutable settings persist through `/api/v1/settings` with the setting writes and their audit records committed atomically in one transaction.
8. Pass an accessibility pass: landmarks, skip link, focus-visible styles, dialog semantics, keyboard operation, labelled controls, live-region status, reduced motion.
9. Normalise empty / loading / partial / error states on the new and updated surfaces, with shared components.
10. Add contrast checks as automated tests for the token sets and motion review for all transitions.

## 3. Non-goals

- Rebuilding the chat workspace into the icon-rail shell; chat keeps its two-pane layout and existing responsive collapse.
- Arbitrary approved-root creation from Settings. Phase 7 lists roots read-only from database metadata only; it adds no filesystem existence probing in the web layer. Directory readiness and initialisation stay in Setup via existing endpoints. Adding arbitrary filesystem roots is deferred to Phase 8 with its own security design.
- Backup and restore endpoints/UI (`/settings/backup`, `/settings/restore`) — deferred to Phase 8.
- Native macOS notifications, new proactivity features, or editing env values from the UI.
- Adding an icon library; the design's Phosphor family is not currently installed. Phase 7 keeps the existing glyph/symbol approach and accessible names, and defers dependency addition.
- Loading web fonts from the network; the system Inter fallback stack stays offline-first.
- Changes to agent, worker, memory, proactivity, skills or MCP behaviour beyond the additive Ollama `ps` client method and the small chat deep-link read.

## 4. Constraints

- No Tailwind. All styling remains custom CSS in `apps/web/src/app/globals.css` (or CSS imported by it).
- Theme preference lives in `localStorage` under `fuse-theme`; server data never depends on it.
- Token pairs used for text/background must meet WCAG AA (≥4.5:1 normal text, ≥3:1 large text and UI boundaries). Verified by unit test parsing the token blocks; the checked pairs cover primary, secondary, muted and faint text (`--text`, `--text-secondary`, `--text-muted`, `--text-faint`) across background, surface, raised, inset and hover surfaces in both themes, plus accent and status combinations on their soft backgrounds.
- Never expose Ollama base URL, env secrets or server-only config values that could leak credentials; displaying env limits is limited to non-secret operational numbers and the sanitized endpoint label. The settings API returns the memory/workspace paths (local user paths already shown in Setup) and numeric limits only.
- Mutation APIs require `isSameOriginMutation` and write `recordAuditEvent`. Model test is inference-only but origin-protected and timeout-bounded.
- Command palette v1 performs no destructive actions (no cancel/delete/rollback).
- Respect `prefers-reduced-motion`.
- Existing unit, integration, build and e2e checks must keep passing.

## 5. Approaches considered

**A — Foundation first (chosen).** Token layer and theme, then shared shell/palette, then `/models`, `/settings` and Command Center on that foundation, migrating existing colour usage in the same phase. Lowest regression risk; new screens are not restyled twice.

**B — Feature first.** Ship the three surfaces, then retrofit tokens/theme/shell. Faster visible screens but every new screen gets rewritten and the UI drifts.

**C — One-pass redesign.** Rewrite all screens, shell and styles together. Most cohesive, but a very large unreviewable diff and high risk to proven flows.

**Decision (user):** approach **A**.

## 6. Architecture

### 6.1 Design tokens

Rewrite the top of `globals.css` around semantic tokens, keeping the existing class names so component markup does not churn. Token groups:

- Surfaces: `--bg`, `--surface`, `--surface-raised`, `--surface-inset`, `--surface-hover`.
- Lines: `--border`, `--border-strong`, `--border-subtle`.
- Text: `--text`, `--text-secondary`, `--text-muted`, `--text-faint`, `--text-on-accent`.
- Accents/status: `--accent`, `--accent-hover`, `--accent-soft`, `--accent-border`, `--success`, `--success-soft`, `--danger`, `--danger-soft`, `--danger-border`, `--warning`, `--warning-soft`, `--info`, `--info-soft`.
- Focus: `--focus-ring`.
- Shape/motion/type: `--radius-sm|md|lg`, `--space-1..6`, `--font-ui`, `--font-mono`, `--transition-fast` (150ms), `--transition-base` (200ms).
- Shadows: `--shadow-overlay` (used sparingly for palette/drawer).

Dark tokens use the design's dark palette (`#0A0B0D` background, `#111419` surface, `#171B21` elevated, `#262C35` border, `#E7E9EC` text, `#8C95A3` muted, `#D9A441` amber, `#5FB49C` teal, `#D96C6C` red, `#7AA2F7` blue). Light tokens use bone `#F6F3EC` background, `#FFFDF8` surface, `#F0ECE2` raised, `#D9D3C6` border, `#15171A` text, `#5C6470` muted, and darkened semantic accents tuned to ≥4.5:1 on light surfaces.

Migration: map the existing near-duplicate literals onto the semantic set (e.g. the many `#171a20/#1d2026/#1f242b` panel tones → surfaces; `#e7e9ec/#e5e7e9/#d8dce1` text tones → text/secondary/muted; `#292e36/#2a3038/#2c323b` borders → border). Replace literals section by section; keep status-specific tints as semantic soft tokens. Add `color-scheme` per theme so native controls match.

`[data-theme="light"]` on `<html>` selects light tokens; `[data-theme="dark"]` selects dark (default when attribute absent).

### 6.2 Theme

- `apps/web/src/lib/theme.ts` — pure helpers: `THEME_STORAGE_KEY`, `ThemePreference = "dark" | "light" | "system"`, `resolveTheme(preference, systemPrefersDark)`, `nextTheme`/`parseStoredTheme`, `themeScript` string.
- `RootLayout` adds an inline `<script>` in `<head>` that reads `localStorage["fuse-theme"]` (default `system`), resolves against `matchMedia("(prefers-color-scheme: dark)")`, and sets `document.documentElement.dataset.theme` before paint. Layout also sets `<html lang="en" suppressHydrationWarning>`.
- `components/theme-control.tsx` — client control used in header (compact three-state menu or toggle) and Settings (full radio group). Updates localStorage, `data-theme`, and listens to system preference changes while set to `system`. Accessible named buttons/radiogroup; announces no intrusive toast.
- No server persistence; theme is per-browser.

### 6.3 Shell and navigation

- `components/site-header.tsx` becomes the shared workspace header:
  - brand link, `<nav aria-label="Primary">` links (Chat, Tasks, Skills, MCP, Memory, Automation, Command Center, Models, Settings), `aria-current="page"` on active.
  - right cluster: command palette button (shows `⌘K` / `Ctrl K` hint), theme control.
  - mobile: nav collapses behind a labelled menu button (`aria-expanded`, `aria-controls`) opening a drawer/popover; Escape closes and restores focus; clicking a link closes. The header does not wrap into a tall stack at 390px.
- `components/app-shell.tsx` (optional thin wrapper) renders skip link, `SiteHeader`, and `<main id="main" tabIndex={-1}>`; existing pages move their `<main>` content under it. New pages use it directly.
- Chat workspace: keeps its own sidebar/thread layout, but adds the skip link, palette hotkey/mount, theme control in chat header, and reads `?conversation=<id>` (via `window.location.search` on mount) to open a conversation created by the Command Center composer.
- `NAV_ITEMS` exported from one module (`lib/navigation.ts`) so header and palette share it, including Models and Settings.

### 6.4 Command palette

- `apps/web/src/lib/command-palette.ts` — pure command model and filtering:
  - `Command = { id, label, hint?, group: "Navigate" | "Actions", keywords: string[], run: () => void }`.
  - `filterCommands(commands, query)` case-insensitive token match over label/keywords; empty query returns all in stable order; deterministic ordering by group then label; highlights not required in v1.
  - Static navigation commands derived from `NAV_ITEMS`; safe actions: toggle theme (cycle dark/light), focus chat composer (navigates to `/` and focuses). No mutations.
- `components/command-palette.tsx` — client dialog:
  - opens on `⌘K` / `Ctrl+K` (ignores when typing in input/textarea? No: palette should still open; prevent default), closes on Escape/backdrop/selection.
  - `role="dialog" aria-modal="true" aria-label="Command palette"`, combobox input `aria-expanded`, `aria-controls`, `aria-activedescendant`, listbox with option ids, arrow key navigation, Enter runs, Home/End optional.
  - focus moves to input on open, trapped inside on Tab/Shift+Tab (focus wraps within the dialog and never reaches the page behind it), restored to opener on close; background scroll locked.
  - empty result state ("No matching commands"), grouped headings.
- Mounted once per page via a shared client component included in `AppShell` and chat workspace.

### 6.5 Model Management (`/models`)

Page renders client `ModelManager` under `AppShell`.

Data and behaviour:

- On load fetch in parallel: `/api/v1/models` (installed), `/api/v1/models/roles`, `/api/v1/models/ps`, `/api/v1/status` (connection/missing roles). Partial failures are shown per section, not as a blank page.
- **Connection card**: Ollama reachable/offline, version if available from status, installed count, refresh button, offline guidance with retry.
- **Installed models**: name, parameter size, quantization, context length, capability badges (completion/tools/embedding/vision), size. Sort: tool-capable first then name. Empty state explains no models are installed (never suggests model download).
- **Running models / memory pressure**: from `/api/v1/models/ps`: list loaded models with size/VRAM/expiry, totals, system memory, pressure badge (`low` / `elevated` / `high`) computed server-side for consistency, warnings:
  - more than two large loaded models (`parameterSize` ≥13B or size ≥8 GiB) → warning naming them;
  - `high` pressure (total loaded bytes ≥70% of system RAM) → warning;
  - Ollama offline → `503 OLLAMA_OFFLINE`, UI shows offline state for this card only.
- **Roles**: reuse `PUT /api/v1/models/roles`; role names, labels and required capabilities come from the shared `@fuse/contracts/roles` module (also used by the database repository, Setup and the model/test APIs). Each role shows label, required capabilities, select of compatible models (keep currently assigned model selectable even if incompatible, flagged), an enabled toggle independent of model selection, and save per role sending only `{ role, modelName, enabled }` for that role with role-scoped success/error feedback. An enabled role with an incompatible model is rejected (`422 MODEL_CAPABILITY_MISMATCH`); a disabled role may retain an incompatible assignment. Assignment warnings derived client-side from installed models vs role requirements (e.g. no tool-capable primary → chat-only mode notice; embedding model with non-1024 dimension not detectable here, so only capability warnings).
- **Test request**: choose a role (or specific installed model); `POST /api/v1/models/test`; show pending state with disabled button, then success latency + sanitized short reply, or error message. Cancel not required if bounded at 15s, but UI must re-enable on completion/error.

Pure logic in `apps/web/src/lib/model-health.ts` for pressure classification and warnings (tested), even though the route also uses it.

### 6.6 Settings (`/settings`)

Page renders client `SettingsWorkspace` under `AppShell`, backed by:

- `GET /api/v1/settings` — aggregate read:
  ```json
  {
    "directories": { "memory": "...", "workspace": "..." },
    "limits": {
      "workerConcurrency": 2, "maxAgentSteps": 8, "contextTokenBudget": 8000,
      "artifactRetentionDays": 30, "approvalTtlHours": 24,
      "webPort": 3210, "dbPort": 55432, "ollamaEndpoint": "http://127.0.0.1:11434"
    },
    "roots": [{ "id", "path", "label", "mode", "updatedAt" }],
    "quietHours": { "enabled": false, "start": "22:00", "end": "07:00" },
    "dreamSchedule": { "enabled": false, "intervalHours": 24, "lookbackDays": 7, "batchLimit": 5, ... },
    "latestScheduledRun": null,
    "activeDreamRun": null,
    "updatedAt": null
  }
  ```
  Limits and directories come from `loadEnv()`, marked read-only in UI with a hint that changing them requires editing `.env` and restarting. `ollamaEndpoint` is a sanitized label containing only the origin (`scheme://host:port`) of `OLLAMA_BASE_URL`; credentials, path, query and fragment are never returned, and malformed or non-HTTP(S) values report `"Configured endpoint"`. Raw Ollama base URLs and environment secrets are never exposed. `updatedAt` is the latest stored `AppSetting.updatedAt` for quiet hours and the dream schedule, or `null` when neither row exists.
- `PATCH /api/v1/settings` — body `{ quietHours?, dreamSchedule? }` (at least one). Validates both payloads with the existing `@fuse/memory` schemas before any write; invalid input rejects the whole request 422 `INVALID_SETTINGS` (the dedicated quiet-hours and dream-schedule endpoints keep their specific `INVALID_QUIET_HOURS` / `INVALID_DREAM_SCHEDULE` codes). Applies all setting upserts and their audit events (`proactivity_quiet_hours_updated`, `memory_dream_schedule_updated`, targetType `app_setting`) inside one `db.$transaction` using the exported setting keys; if either the writes or the audit rows fail, the transaction rolls back and the route returns 503 `SETTINGS_UNAVAILABLE` (no partial update, no silent audit loss). Returns the refreshed aggregate after commit. If the commit succeeds but reloading the aggregate fails, the route returns 200 `{ saved, warning }` with the committed values and a refresh warning; the UI applies the saved values and shows the warning without replacing the rest of its aggregate state.
- `GET /api/v1/settings/roots` — lists `listApprovedRoots()` from the database as `{ id, path, label, mode, updatedAt }` sorted by label. No filesystem probing in the web layer.
- Approved roots section: read-only table (label, path, mode, updated). Link to `/setup` for directory readiness and initialisation. No arbitrary path input (see non-goals).
- Quiet hours section: enabled checkbox, start/end `<input type="time">`, save via PATCH; client validates HH:mm.
- Dream schedule section: enabled checkbox, interval hours, lookback days, batch limit; shows latest run status/`activeRun` from `/api/v1/memory/dream/schedule` (fetched alongside settings or embedded) and link to Memory. Save via PATCH.
- Model roles link to `/models`.
- All controls labelled; save buttons disabled while pending; success status in `role="status"`, errors in `role="alert"`.

`POST /api/v1/settings/roots` is intentionally not implemented in Phase 7; documented as deferred to Phase 8.

### 6.7 Command Center

Rebuild `components/command-center.tsx` (keeping `SiteHeader`/shell and existing status fetch):

- **Greeting**: "Good morning/afternoon/evening." computed from local clock, plus today's date. No invented user name.
- **Composer**: labelled textarea ("Ask FUSE anything") + send button; submit creates a conversation via `POST /api/v1/conversations`, posts the message via `POST /api/v1/conversations/:id/messages` (same contract chat uses), then navigates to `/?conversation=<id>`; pending/error states; refuses empty/whitespace. If conversation creation succeeds but message post fails, navigate to the conversation anyway and surface the error? Simpler: on message failure show error and link to the created conversation. This is a real data path, no mock.
- **Health**: existing readiness cards (Database, Ollama, Worker, Memory directory, Workspace) + installed models + memory file count, with per-card status and link to `/setup` or `/models` when not ready.
- **Active tasks**: `GET /api/v1/tasks?status=PENDING` and `status=RUNNING` (or one call filtered; two calls acceptable) → up to 5 recent with title, status, link to `/tasks`. Empty state "No active tasks."
- **Reminders**: from `/api/v1/proactivity/reminders` → active reminders sorted by due date, up to 5, link to `/automation`. Empty state.
- **Notifications**: unread from `/api/v1/proactivity/notifications` → up to 5 with severity/title/time and a "Mark read" button (PUT existing endpoint), link to `/automation`. Empty state.
- **Recent memory activity**: reuse `status.recentAudit` filtered/all plus memory file count and latest dream run from `/api/v1/memory/dream/schedule` (latestScheduledRun/activeRun); link to `/memory`. Keep audit list with action/target/time.
- **Quick actions**: links to New chat, Tasks, Memory, Automation, Models, Settings; Run dream / Reindex are links/controls only if they exist safely; to keep scope tight, quick actions are navigation links plus "New task" (to `/tasks`).
- Refresh button and 10s polling retained; polling pauses when `document.hidden` to avoid needless work.
- Each section has independent loading/empty/error state; a partial endpoint failure does not hide other sections.

### 6.8 Shared states, accessibility, motion, performance

- `components/ui-states.tsx`: `LoadingBlock` (with `role="status"`), `EmptyState`, `ErrorNotice` (`role="alert"`, optional retry), `PartialNotice`, `Badge`.
- `components/app-shell.tsx` includes skip link (`Skip to content`), header, `<main id="main">`.
- Focus-visible: token-based outline on all interactive elements; do not remove outlines.
- Forms: explicit `<label>`; errors tied with `aria-describedby` where practical; buttons expose pending state via `disabled` + `aria-busy`.
- Palette handles Tab/Shift+Tab focus trapping (wrapping inside the dialog), Escape, and focus restore; mobile nav handles Escape/focus restore and closes on navigation.
- Motion: use `--transition-fast/base`; keep reduced-motion override; no animated layout jumps; palette/drawer fade only (or appear instantly under reduced motion). Verify no transition exceeds 250ms.
- Performance: no new client bundles beyond small components; palette command list is static; model `ps` and test are on demand; Command Center polling skips hidden tabs; no new network on chat until palette is opened; keep server components as pages rendering client workspaces.
- Icons remain text glyphs/symbols with `aria-hidden` where decorative.

### 6.9 Ollama client addition

Add to `packages/ollama`:
- `mapping.ts`: `OllamaPsResponseSchema` / `OllamaRunningModelSchema` and `parseOllamaPsResponse` producing `{ name, sizeBytes, sizeVramBytes, digest, expiresAt, parameterSize, quantization }`. `expires_at` accepts only a finite number or a parseable date string; malformed date strings fail parsing with the sanitized `INVALID_RESPONSE_MESSAGE` (tested).
- `client.ts`: `async listRunning(): Promise<RunningModel[]>` calling `fetchJson("/api/ps")` and parsing. Additive; no change to existing methods.
- Export new types/functions from `packages/ollama/src/index.ts`.
- Run GitNexus `impact` before editing since `OllamaClient` is on chat/worker paths; the change is additive and covered by client unit tests.

## 7. API contracts

All routes `runtime = "nodejs"`, `dynamic = "force-dynamic"`, Zod-validated, origin-protected mutations.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/models/ps` | Running models + totals + system memory + pressure + warnings |
| POST | `/api/v1/models/test` | Bounded test completion for `{ role }` or `{ model }` |
| GET | `/api/v1/settings` | Aggregate settings read |
| PATCH | `/api/v1/settings` | Update quiet hours and/or dream schedule; setting upserts and audits commit in one transaction |
| GET | `/api/v1/settings/roots` | Approved roots from database metadata (no filesystem probing) |

Error shape stays `{ error: { code, message } }`. Codes: `OLLAMA_OFFLINE` (503), `MODEL_ROLE_UNASSIGNED` (422), `MODEL_NOT_FOUND` (422), `MODEL_NOT_TESTABLE` (422), `MODEL_TEST_FAILED` (502), `INVALID_MODEL_TEST` (422), `DATABASE_UNAVAILABLE` (503), `INVALID_ROLES` (422), `ROLE_SAVE_FAILED` (503), `MODEL_CAPABILITY_MISMATCH` (422), `INVALID_SETTINGS` (422), `INVALID_QUIET_HOURS` (422), `INVALID_DREAM_SCHEDULE` (422), `CROSS_ORIGIN` (403), `SETTINGS_UNAVAILABLE` (503). `PUT /api/v1/models/roles` accepts strict `{ roles: [{ role, modelName, enabled }] }` with unique roles, validates enabled assignments against Ollama capabilities, saves and audits the supplied roles, and returns the saved role rows; invalid payloads return `INVALID_ROLES` and capabilities/Ollama failures are sanitized.

`POST /api/v1/models/test` details: accept exactly one of `role` (`primary|fast|memory|embedding|vision`) or `model`; for role, require an enabled role with an assigned model and completion capability; timeout via `AbortSignal.timeout(15_000)`; prompt asks for a single short reply; return `{ ok: true, model, role?, latencyMs, reply }` with reply truncated to 200 chars. Never retry on timeout; errors sanitized without endpoint/config leakage.

`GET /api/v1/models/ps` reads `os.totalmem()`; pressure: `high` if loaded bytes ≥70% RAM, `elevated` ≥40%, else `low`. Warnings as in §6.5.

## 8. Data model

No Prisma migration. Settings reuse `AppSetting` (quiet hours, dream schedule already stored there) and `ApprovedRoot`. Theme preference is browser-local. Model roles already exist.

## 9. Testing strategy

TDD: failing test → confirm reason → minimal implementation.

Unit (Vitest, node):
- `apps/web/src/lib/theme.test.ts` — preference resolution, parsing, script escaping/safe default.
- `apps/web/src/lib/command-palette.test.ts` — empty query ordering, case-insensitive match, keyword match, no-match.
- `apps/web/src/lib/model-health.test.ts` — pressure thresholds, large-model count warnings, warning text determinism, and installed-model sorting (tool-capable first then name, non-mutating).
- `apps/web/src/lib/contrast.test.ts` — parse `:root` and `[data-theme="light"]` token blocks from `globals.css`; assert defined token completeness and AA contrast for primary, secondary, muted and faint text on background/surface/raised/inset/hover surfaces, text/accent, and accent/status tokens on their soft backgrounds. Also assert no raw hex colour exists outside token blocks (migration guard; allow transparent/currentColor/rgba of tokens).
- `packages/ollama/src/*.test.ts` — `parseOllamaPsResponse` valid / missing models / negative size / malformed `expires_at` string; `listRunning` uses `/api/ps` and propagates invalid response.
- Route tests mocking `@fuse/ollama`, `@fuse/database`, `@fuse/config`, `@fuse/memory`: `/api/v1/models/ps` (ok, offline 503, invalid payload), `/api/v1/models/test` (role ok, model ok, unassigned role 422, incompatible role 422 `MODEL_NOT_TESTABLE`, missing model 422 `MODEL_NOT_FOUND`, invalid payload 422, origin 403, timeout/failure 502, offline 503, reply truncation), `/api/v1/models/roles` (GET stored roles, single-role save/audit, disabled incompatible assignment allowed, enabled incompatible rejected, invalid/duplicate/empty/unknown payload 422, cross-origin 403, sanitized 503), `/api/v1/settings` GET (aggregate with sanitized endpoint and `updatedAt`), PATCH (quiet hours only, schedule only, both in one transaction, invalid rejects before transaction, transaction failure 503 with no silent audit loss, post-commit refresh failure 200 `{ saved, warning }`, origin 403), `/api/v1/settings/roots` GET (database metadata only). Palette unit tests cover filtering; e2e covers Tab/Shift+Tab focus trap.
- `apps/web/src/lib/navigation.test.ts` — nav includes Models and Settings exactly once.

Integration (real DB, `fuse_test`):
- Settings GET/PATCH against real `AppSetting` persistence and roots list (using temporary approved root row, cleaned up).
- Ensure existing quiet-hours/dream-schedule endpoints still behave and updated values round-trip.
- Model routes use fake local Ollama `fetchImpl` via dependency? Routes instantiate `OllamaClient`; keep integration to settings; model routes covered by unit route tests plus live manual/E2E check with local Ollama.

E2E (Playwright, existing dev server):
- Existing shell/command-center/setup/memory/tasks specs updated for new header (Models/Settings links).
- Command palette opens with Ctrl+K, filters, Enter navigates to `/models`.
- Theme: switch to light in Settings or header, reload, `html[data-theme="light"]` persists; no flash is manual/visual check.
- `/models` renders headings, installed/running/roles sections with honest states (may be offline in CI; assert headings and offline state).
- `/settings` renders directories, limits, roots, quiet hours, dream schedule; save round-trips.
- Command Center composer (only if Ollama/DB available) — guard or keep as manual live check to avoid CI model dependency; at minimum headings, composer textbox, and active-task/reminders/notifications/audit sections render empty states.
- Mobile viewport 390×844: header menu button toggles nav; no horizontal overflow on `/`, `/command-center`, `/models`, `/settings`.

Accessibility verification: keyboard walkthrough of palette/mobile nav/palette dialog; contrast unit test; check headings/landmarks; axe not added as dependency (manual checklist in report).

## 10. Implementation order

1. Tokens + theme helpers + contrast test; migrate `globals.css` colours; `RootLayout` theme script; `ThemeControl`.
2. `navigation.ts`, shared `SiteHeader` + `AppShell` + mobile drawer; update pages to shell; skip link; chat palette/theme integration and `?conversation` deep link.
3. Command palette logic + tests + component + hotkey.
4. Ollama `listRunning` + tests (impact check first); `/api/v1/models/ps`, `/api/v1/models/test` + tests; `model-health` logic; `/models` page.
5. `/api/v1/settings`, `/api/v1/settings/roots` + tests; `/settings` page.
6. Command Center completion with per-section states and composer.
7. Accessibility, motion, states pass across existing pages; e2e specs.
8. Full verification: typecheck, unit, integration, build, live UI checks (light/dark, mobile, palette, models, settings, command center composer, chat regression), GitNexus `detect-changes` before commit; phase report.

## 11. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Token migration causes visual regressions | Map literals in grouped sections; run all e2e; capture before/after screenshots of each screen in dark and light; contrast test. |
| Light theme misses hard-coded colours in components | Unit guard test fails on raw hex in `globals.css`; grep all `.tsx` for colour literals. |
| Chat regressions from shell changes | Chat layout untouched except theme/palette/skip link/query read; existing chat tests and live stop/reply check repeated. |
| Palette steals typing shortcuts | Only ⌘K/Ctrl+K; Escape/arrow handling scoped to open dialog; ignores IME composition. |
| Model test hangs or retries | 15s AbortSignal timeout, no retry on abort, route returns 502; UI disables while pending. |
| Settings partial write or lost audit | Validate both payloads before any write; commit setting upserts and audit rows in one transaction; rollback and 503 on failure. |
| `/api/ps` shape differences across Ollama versions | Strict Zod parse, optional detail fields, invalid response handled as 502/offline-style error with message; unit tests for variants. |
| Polling load | Pause polling when tab hidden; 10s interval retained. |

## 12. Acceptance criteria

1. `globals.css` contains semantic dark and light token sets; automated contrast test passes; no raw colour literals outside tokens.
2. Theme switches dark/light/system instantly, persists across reload without flash, and every main screen is legible in light mode.
3. Header is usable at 390px and desktop; palette opens via ⌘K/Ctrl+K, is keyboard operable, navigates, and has accessible dialog/listbox semantics.
4. Command Center shows real health, greeting, composer that starts a real conversation and opens chat, active tasks, reminders, unread notifications, recent memory activity, quick actions, with per-section empty/loading/error states.
5. `/models` shows connection, installed models with capabilities/context/params, running models and pressure, role assignment with warnings, and test request with bounded latency.
6. `/settings` shows directories, approved roots from database metadata, read-only env limits, quiet hours, dream schedule (with latest run), links to models/setup; PATCH commits settings and audits atomically.
7. Accessibility pass: skip link, landmarks, labels, focus-visible, dialog focus trap/restore, live regions, reduced motion.
8. `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, and e2e pass; live UI verification recorded; GitNexus change check clean before commit.

## 13. Deviations and deferred items

- `POST /api/v1/settings/roots` (arbitrary approved-root addition) deferred to Phase 8 security work; Settings lists roots read-only from database metadata and links to Setup for directory readiness/initialisation.
- Backup/restore deferred to Phase 8.
- Full icon-rail shell for chat deferred; chat keeps its sidebar.
- Phosphor icons and web-font loading deferred (offline-first, no new dependency).
- Native macOS notifications remain out of scope.
