# FUSE Phase 7 — Product Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Phase 7 product-polish slice: semantic dark/light design tokens, persisted theme, responsive shared shell with command palette, completed Command Center, `/models`, and `/settings`, with accessibility and state polish.

**Architecture:** Foundation first. A semantic token layer in `globals.css` drives both themes; a shared `AppShell`/`SiteHeader` and keyboard command palette sit on top; new API routes (`/api/v1/models/ps`, `/api/v1/models/test`, `/api/v1/settings`, `/api/v1/settings/roots`) feed three new/updated client workspaces. No Prisma migration; existing services own the setting schemas and keys, and settings mutations write their setting rows and audit records atomically in one transaction.

**Tech Stack:** Next.js 16 app router, React 19, TypeScript strict, Zod, Vitest (node env, no jsdom), Playwright, Prisma/PostgreSQL, Ollama HTTP API, custom CSS only (no Tailwind).

**Spec:** `docs/superpowers/specs/2026-12-21-fuse-phase-7-product-polish-design.md`

## Global Constraints

- No Tailwind; all styling stays in `apps/web/src/app/globals.css` (custom CSS only).
- `globals.css` has no raw hex colour literals outside the `:root` and `[data-theme="light"]` token blocks after Task 1; no component `.tsx` introduces raw hex colours.
- Theme storage key is `fuse-theme` with values `dark | light | system`, default `system`.
- Mutating APIs call `isSameOriginMutation(request)` and return `{ error: { code, message } }` with the codes listed in the spec §7.
- Settings PATCH validates all inputs before any write; audit events: `proactivity_quiet_hours_updated` (targetType `app_setting`, targetId `proactivity.quietHours`), `memory_dream_schedule_updated` (targetType `app_setting`, targetId `memory.dream.schedule`).
- Model test timeout is 15 000 ms via `AbortSignal.timeout(15_000)`; reply truncated to 200 characters; no endpoint/config leakage in errors.
- Command palette performs navigation and safe actions only (no destructive mutations).
- Respect `prefers-reduced-motion`; transitions 150–250 ms max.
- TDD: failing test first, verify failure reason, then minimal implementation.
- GitNexus: before editing a shared symbol run `node .gitnexus/run.cjs impact "<symbol>" --direction upstream --repo .`; before every commit run `node .gitnexus/run.cjs detect-changes --scope all --repo .`. Treat `UNKNOWN`/`partial` as unresolved.
- Unit tests run with `pnpm test` (includes `packages/**/src/**/*.test.ts` and `apps/**/src/**/*.test.ts`). Integration tests need `DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"`.

## Review Focus

- **Corrupt/absent theme storage or missing `matchMedia`:** `localStorage["fuse-theme"]` containing junk, storage throwing (private mode), or server/test environment without `matchMedia` must fall back to system→dark without throwing or flashing.
- **Malformed Ollama `/api/ps` payloads:** missing `models`, non-array, negative sizes, or bad `expires_at` must produce the sanitized invalid-response error and a clean offline/error state, never a 500 crash or leaked base URL.
- **Settings PATCH with one invalid field among two:** `{ quietHours: valid, dreamSchedule: invalid }` must write neither setting and return 422.
- **Palette typing interference:** typing in the chat textarea, search inputs, or during IME composition must not be hijacked; only ⌘K/Ctrl+K opens it, Escape closes and restores focus, arrows/Enter only act inside the open dialog.
- **Narrow viewport (390×844):** open mobile nav and open palette must not cause horizontal overflow; menu closes on link click/Escape, focus is not lost, and long nav labels wrap inside the drawer rather than widening the page.

---

### Task 1: Design tokens, contrast guard and CSS migration

**Files:**
- Create: `apps/web/src/lib/contrast.ts`
- Create: `apps/web/src/lib/contrast.test.ts`
- Modify: `apps/web/src/app/globals.css` (all 468 lines)

**Interfaces:**
- Consumes: existing CSS class names (keep them; only colours change).
- Produces: `parseTokenBlock(css: string, selector: string): Record<string, string>`, `contrastRatio(hexA: string, hexB: string): number`, and semantic token names used by every later task: `--bg`, `--surface`, `--surface-raised`, `--surface-inset`, `--surface-hover`, `--border`, `--border-strong`, `--border-subtle`, `--text`, `--text-secondary`, `--text-muted`, `--text-faint`, `--text-on-accent`, `--accent`, `--accent-hover`, `--accent-soft`, `--accent-border`, `--success`, `--success-soft`, `--danger`, `--danger-soft`, `--danger-border`, `--warning`, `--warning-soft`, `--info`, `--info-soft`, `--focus-ring`, `--shadow-overlay`, `--radius-sm`, `--radius-md`, `--radius-lg`, `--transition-fast`, `--transition-base`, `--font-ui`, `--font-mono`.

- [ ] **Step 1: Write the failing contrast/token test**

`apps/web/src/lib/contrast.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseTokenBlock } from "./contrast";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const dark = parseTokenBlock(css, ":root");
const light = parseTokenBlock(css, '[data-theme="light"]');
const COLOR_TOKENS = ["--bg","--surface","--surface-raised","--surface-inset","--surface-hover","--border","--border-strong","--border-subtle","--text","--text-secondary","--text-muted","--text-faint","--text-on-accent","--accent","--accent-hover","--accent-soft","--accent-border","--success","--success-soft","--danger","--danger-soft","--danger-border","--warning","--warning-soft","--info","--info-soft","--focus-ring"];
const PAIRS: Array<[string, string]> = [
  ["--text","--bg"], ["--text","--surface"], ["--text-secondary","--surface"], ["--text-muted","--surface"], ["--text-muted","--surface-raised"],
  ["--text-faint","--bg"], ["--text-faint","--surface"], ["--text-faint","--surface-raised"],
  ["--accent","--surface"], ["--text-on-accent","--accent"], ["--success","--surface"], ["--danger","--surface"], ["--info","--surface"],
  ["--success","--success-soft"], ["--danger","--danger-soft"], ["--warning","--warning-soft"], ["--info","--info-soft"]
];

describe("design tokens", () => {
  it.each([["dark", dark], ["light", light]] as const)("%s theme defines every colour token", (_name, tokens) => {
    for (const token of COLOR_TOKENS) expect(tokens[token], token).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
  it.each([["dark", dark], ["light", light]] as const)("%s theme meets AA contrast for text pairs", (_name, tokens) => {
    for (const [fg, bg] of PAIRS) {
      expect(contrastRatio(tokens[fg]!, tokens[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("has no raw hex colours outside the token blocks", () => {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/:root\s*\{[^}]*\}/, "").replace(/\[data-theme="light"\]\s*\{[^}]*\}/, "");
    expect(stripped.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
  it("keeps reduced-motion override", () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run apps/web/src/lib/contrast.test.ts -t "design tokens"` (or `pnpm test -- apps/web/src/lib/contrast.test.ts`)
Expected: FAIL because `./contrast` does not exist.

- [ ] **Step 3: Implement `contrast.ts`**

`parseTokenBlock(css, selector)` finds the block by selector text, extracts `--name: value;` declarations, trims, returns map. `contrastRatio(a, b)` expands 3/6-digit hex to RGB, computes WCAG relative luminance, returns `(max+0.05)/(min+0.05)`. Throw on non-hex input.

- [ ] **Step 4: Replace the top of `globals.css` with token blocks and migrate all colours**

Dark tokens (in `:root`): bg `#0A0B0D`, surface `#111419`, surface-raised `#171B21`, surface-inset `#0D1014`, surface-hover `#1C2129`, border `#262C35`, border-strong `#343C48`, border-subtle `#1E242C`, text `#E7E9EC`, text-secondary `#B8C0CA`, text-muted `#9AA3AF`, text-faint `#8A93A1`, text-on-accent `#171207`, accent `#D9A441`, accent-hover `#E6B85A`, accent-soft `#2A2417`, accent-border `#4C4331`, success `#5FB49C`, success-soft `#152620`, danger `#D96C6C`, danger-soft `#2B181A`, danger-border `#4A2427`, warning `#E0C884`, warning-soft `#2A2417`, info `#7AA2F7`, info-soft `#172033`, focus-ring `#D9A441`, shadow-overlay `rgba(0,0,0,.55)`.

Light tokens (in `[data-theme="light"]`): bg `#F6F3EC`, surface `#FFFDF8`, surface-raised `#F0ECE2`, surface-inset `#ECE7DB`, surface-hover `#E7E1D4`, border `#D9D3C6`, border-strong `#BDB5A4`, border-subtle `#E5DFD2`, text `#15171A`, text-secondary `#3A3F47`, text-muted `#5C6470`, text-faint `#626A75`, text-on-accent `#FFFDF8`, accent `#8C5A08`, accent-hover `#744A06`, accent-soft `#F5E9CF`, accent-border `#D9BE85`, success `#236B56`, success-soft `#E1F0EA`, danger `#B03A3A`, danger-soft `#F7E4E4`, danger-border `#E0B4B4`, warning `#6F5208`, warning-soft `#F6ECCE`, info `#2F5DA8`, info-soft `#E3EBFA`, focus-ring `#8C5A08`, shadow-overlay `rgba(21,23,26,.18)`.

Add `:root { color-scheme: dark; }` and `[data-theme="light"] { color-scheme: light; }` (combine into the token blocks). Add shape/motion/type tokens: radii 6/10/14px, `--transition-fast: 150ms ease`, `--transition-base: 200ms ease`, `--font-ui: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`, `--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`.

Migrate every colour literal in the rest of the file using this mapping (apply the nearest semantic role per rule; near-duplicates converge):
- Page/background tones (`#111318`, `#12151a`, `#0f1216`, `#101318`, `#0a0a0f`) → `--bg`/`--surface-inset` for inputs.
- Panels/cards/sidebars (`#171a20`, `#14171c`, `#15181d`, `#1b1e24`, `#1c2027`, `#20242a`, `#23272e`) → `--surface`; raised/hover → `--surface-raised`/`--surface-hover`.
- Borders/dividers (`#272c34`, `#292e36`, `#2a3038`, `#2c323b`, `#303741`, `#343a44`) → `--border`; stronger `#3a414b`/`#3d4450` → `--border-strong`; subtle `#1e242c`-like → `--border-subtle`.
- Primary text (`#e7e9ec`, `#e5e7e9`, `#eceef0`, `#f0f1f2`, `#f2f1ee`, `#ececea`) → `--text`; secondary (`#c4cbd4`, `#cbd0d6`, `#ccd1d7`, `#d5d9de`, `#d8dce1`, `#aab2bc`, `#aeb4bd`) → `--text-secondary`; muted (`#929aa5`, `#8f98a3`, `#9aa2ad`, `#7f8894`) → `--text-muted`; faint (`#6b6b80`, `#6f7883`, `#717a86`, `#646c77`) → `--text-faint`. (Dark `--text-faint`/`--text-muted` values above are deliberately tuned to pass AA on background, surface and raised; the old `#6F7883` fails at 3.86:1 on `--surface-raised`.)
- Amber (`#d9a441`, `#e6b85a`, `#e6c98f`, `#dfbd71`, `#e2c078`, `#e4c275`, `#d6c79f`? use accent-hover for bright hover text) → `--accent` (solid buttons/focus) or `--accent-hover` (hover text); amber-tinted panels (`#2a2417`, `#332e1c`, `#2a2417`, `#242017`, `#2b2417`) → `--accent-soft`; amber borders (`#4c4331`, `#65583b`, `#59503d`, `#47402f`) → `--accent-border`.
- Teal/success (`#5fb49c`, `#96d3b4`, `#a2d4c3`) → `--success`; green-tinted panels (`#1f352c`, `#20342f`, `#151d1a`, `#26332d`) → `--success-soft`; `#3d5a4e` → `--success` border via `--border-strong` or `color-mix`.
- Red/danger (`#d96c6c`, `#edb1b1`, `#f2bcbc`, `#e2aaaa`, `#e5b0b0`) → `--danger`; red-tinted panels (`#3a2527`, `#2b181a`, `#4a2427`, `#2b1a1a`) → `--danger-soft`; red borders (`#6b3438`, `#5a2b2f`, `#4a2427`) → `--danger-border`.
- Blue/info (`#7aa2f7`, `#8fc3e8`) → `--info`; blue-tinted panels (`#1d3040`, `#172033`) → `--info-soft`.
- Warning text (`#e0c884`) → `--warning`; warning panels (`#2a2417`, `#332e1c`) → `--warning-soft`.
- Alpha hex (`#d9a44113`, `#5fb49c66`, `#5fb49c55`, `#d96c6c66`, `#0002`, `#0003`) → `color-mix(in srgb, var(--accent|--success|--danger|--bg) 8%/40%/25%, transparent)` matching the alpha.
- Anything not listed: map to the closest token by role; do not leave a literal.
- Keep font-family usages using `var(--font-ui)` / `var(--font-mono)` where they represent UI vs data/IDs.
- Ensure `.skip-link` styles are added (visually hidden until `:focus-visible`, then fixed top-left with `--surface-raised`, `--border`, `--text`, z-index above header).

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm test -- apps/web/src/lib/contrast.test.ts`
Expected: PASS (all 4 tests). Also run `grep -nE '#[0-9a-fA-F]{3,8}' apps/web/src/app/globals.css | head` and confirm matches are only inside the two token blocks.

- [ ] **Step 6: Quick visual sanity check**

Run: `pnpm --filter @fuse/web typecheck` (CSS doesn't affect TS) and `pnpm build` later; for now confirm dev page loads via existing e2e smoke if server available, otherwise defer to Task 12. Commit:

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/app/globals.css apps/web/src/lib/contrast.ts apps/web/src/lib/contrast.test.ts
git commit -m "feat: add semantic design tokens and light theme palette"
```

---

### Task 2: Theme runtime, root layout script and ThemeControl

**Files:**
- Create: `apps/web/src/lib/theme.ts`
- Create: `apps/web/src/lib/theme.test.ts`
- Create: `apps/web/src/lib/ui-events.ts`
- Create: `apps/web/src/lib/theme-client.ts`
- Create: `apps/web/src/components/theme-control.tsx`
- Modify: `apps/web/src/app/layout.tsx`

**Interfaces:**
- Consumes: token blocks and `[data-theme="light"]` from Task 1.
- Produces:
  - `theme.ts`: `type ThemePreference = "dark" | "light" | "system"`, `THEME_STORAGE_KEY = "fuse-theme"`, `resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): "dark" | "light"`, `parseThemePreference(value: unknown): ThemePreference`, `themeInitScript(): string`.
  - `ui-events.ts`: `THEME_CHANGE_EVENT = "fuse-theme-change"`, `PALETTE_OPEN_EVENT = "fuse-open-palette"`.
  - `theme-client.ts`: `getStoredTheme(): ThemePreference`, `setThemePreference(preference: ThemePreference): void` (resolves, sets `document.documentElement.dataset.theme`, writes storage, dispatches `THEME_CHANGE_EVENT`), `subscribeSystemTheme(onChange: () => void): () => void`.
  - `theme-control.tsx`: `<ThemeControl compact?: boolean />` — `<div role="radiogroup" aria-label="Theme">` containing three `<button type="button" role="radio" aria-checked={...}>` options labelled Dark/Light/System; applies on click and reacts to `THEME_CHANGE_EVENT` and system changes.

- [ ] **Step 1: Write failing theme tests**

`theme.test.ts` assertions:
```ts
expect(parseThemePreference(null)).toBe("system");
expect(parseThemePreference("sepia")).toBe("system");
expect(parseThemePreference("light")).toBe("light");
expect(resolveTheme("dark", false)).toBe("dark");
expect(resolveTheme("light", true)).toBe("light");
expect(resolveTheme("system", true)).toBe("dark");
expect(resolveTheme("system", false)).toBe("light");
const script = themeInitScript();
expect(script).toContain("fuse-theme");
expect(script).toContain("dataset.theme");
expect(script).toContain("matchMedia");
expect(script).toContain("try");
// evaluate against a fake globals object with throwing localStorage and no matchMedia:
const run = new Function("localStorage", "document", "window", script);
expect(() => run({ getItem() { throw new Error("denied"); } }, { documentElement: { dataset: {} } }, {})).not.toThrow();
```
(Adapt the script to tolerate missing `window.matchMedia` and storage exceptions; default resolves to `"dark"` when system can't be read, or `"light"` only when matchMedia says light.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- apps/web/src/lib/theme.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement theme helpers, client helpers and layout**

`themeInitScript()` returns an IIFE string: reads `localStorage.getItem("fuse-theme")`, validates against the three values, resolves system via `window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches`, sets `document.documentElement.dataset.theme` inside `try/catch` with dark fallback.

`RootLayout`:
```tsx
<html lang="en" suppressHydrationWarning>
  <head><script dangerouslySetInnerHTML={{ __html: themeInitScript() }} /></head>
  <body>{children}</body>
</html>
```

`ThemeControl` reads preference on mount, respects `compact` for header layout, applies via `setThemePreference`. Add CSS classes `.theme-control`, `.theme-control.compact`, `.theme-option` to `globals.css` using tokens only.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm test -- apps/web/src/lib/theme.test.ts && pnpm --filter @fuse/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/lib/theme.ts apps/web/src/lib/theme.test.ts apps/web/src/lib/ui-events.ts apps/web/src/lib/theme-client.ts apps/web/src/components/theme-control.tsx apps/web/src/app/layout.tsx apps/web/src/app/globals.css
git commit -m "feat: add persisted dark/light/system theme"
```

---

### Task 3: Shared navigation, responsive header and AppShell

**Files:**
- Create: `apps/web/src/lib/navigation.ts`
- Create: `apps/web/src/lib/navigation.test.ts`
- Create: `apps/web/src/components/app-shell.tsx`
- Modify: `apps/web/src/components/site-header.tsx`
- Modify: `apps/web/src/components/command-center.tsx`, `automation-center.tsx`, `memory-workspace.tsx`, `mcp-manager.tsx`, `setup-workspace.tsx`, `skills-explorer.tsx`, `task-center.tsx` (swap `<main className=...><SiteHeader .../>` wrapper for `AppShell`)
- Modify: `apps/web/src/app/globals.css` (header/nav/mobile drawer/skip-link styles)

**Interfaces:**
- Consumes: `ThemeControl` (Task 2), `PALETTE_OPEN_EVENT` (Task 2).
- Produces:
  - `NAV_ITEMS: readonly { href: string; label: string; glyph: string; keywords: string[] }[]` containing Chat `/`, Tasks `/tasks`, Skills `/skills`, MCP `/mcp`, Memory `/memory`, Automation `/automation`, Command Center `/command-center`, Models `/models`, Settings `/settings`.
  - `<SiteHeader active: string />` renders brand link to `/`, one `<nav id="primary-nav" aria-label="Primary">` (inline links on desktop; on narrow widths the same nav is hidden with `display: none` until opened and styled as a drawer, so there are never duplicate link/nav landmarks in the DOM) with links and `aria-current="page"` (glyph spans marked `aria-hidden="true"` so link accessible names are exactly the labels), a "Command palette" button dispatching `PALETTE_OPEN_EVENT` (with `⌘K` hint), `<ThemeControl compact />`, and at narrow widths a menu button (`aria-label="Menu"`, `aria-expanded`, `aria-controls="primary-nav"`) toggling the drawer. Escape closes the drawer and returns focus to the menu button; clicking a link closes it.
  - `<AppShell active: string; className?: string; children: React.ReactNode />` renders skip link → `<SiteHeader active={active} />` → `<main id="main" tabIndex={-1} className={className}>{children}</main>`.

- [ ] **Step 1: Write failing navigation test**

`navigation.test.ts`:
```ts
expect(NAV_ITEMS.map((item) => item.href)).toEqual(["/", "/tasks", "/skills", "/mcp", "/memory", "/automation", "/command-center", "/models", "/settings"]);
expect(new Set(NAV_ITEMS.map((item) => item.href)).size).toBe(NAV_ITEMS.length);
expect(NAV_ITEMS.every((item) => item.label.length > 0 && item.glyph.length > 0 && item.keywords.length > 0)).toBe(true);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- apps/web/src/lib/navigation.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement navigation, header and shell**

Before editing `SiteHeader`, run impact:
`node .gitnexus/run.cjs impact "SiteHeader" --direction upstream --repo .` (expected: callers in 9 workspace components + chat; report risk before proceeding).

Implement `NAV_ITEMS`; rewrite `SiteHeader` as a client component; create `AppShell`. Migrate each workspace component's wrapper: e.g. `command-center.tsx` becomes `return <AppShell active="/command-center" className="command-page">…</AppShell>;`; other components replace `<main className="x"><SiteHeader active="y" />` with `<AppShell active="y" className="x">` and closing `</main>` with `</AppShell>`. Keep inner `<section>` markup unchanged.

CSS: desktop nav single line; at `max-width: 760px` hide inline nav and show menu button; drawer positioned under header, `position: fixed` or absolute panel with max-height and overflow-y auto, links stacked with 44px min tap height, `z-index` below skip link. Ensure header does not wrap to a tall stack at 390px. Add `.skip-link` if not already from Task 1.

- [ ] **Step 4: Verify tests and typecheck**

Run: `pnpm test -- apps/web/src/lib/navigation.test.ts && pnpm --filter @fuse/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/lib/navigation.ts apps/web/src/lib/navigation.test.ts apps/web/src/components/app-shell.tsx apps/web/src/components/site-header.tsx apps/web/src/components/*.tsx apps/web/src/app/globals.css
git commit -m "feat: add responsive shared shell and navigation"
```

---

### Task 4: Accessible command palette

**Files:**
- Create: `apps/web/src/lib/command-palette.ts`
- Create: `apps/web/src/lib/command-palette.test.ts`
- Create: `apps/web/src/components/command-palette.tsx`
- Modify: `apps/web/src/components/app-shell.tsx` (mount palette)
- Modify: `apps/web/src/app/globals.css` (palette styles)

**Interfaces:**
- Consumes: `NAV_ITEMS` (Task 3), `PALETTE_OPEN_EVENT`, `THEME_CHANGE_EVENT` (Task 2), `setThemePreference`, `getStoredTheme` (Task 2).
- Produces:
  - `PaletteCommand { id: string; label: string; hint?: string; group: "Navigate" | "Actions"; keywords: string[] }`.
  - `filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[]` — trims/lowercases query, splits on whitespace; a command matches when every token is a substring of `label + " " + keywords.join(" ")`; empty query returns commands unchanged; preserves order.
  - `paletteCommands(): Array<{ command: PaletteCommand; run: () => void }>` built from `NAV_ITEMS` (group Navigate, hint href, run `window.location.assign(href)`) plus Actions: `toggle-theme` "Toggle theme" (reads `document.documentElement.dataset.theme`, sets opposite via `setThemePreference`), `open-chat` "Go to chat" (navigate `/`). No mutation commands.
  - `<CommandPalette />` listens for `keydown` (`(metaKey || ctrlKey) && key.toLowerCase() === "k"` → preventDefault, open; ignores when `event.isComposing`), and `PALETTE_OPEN_EVENT`. Dialog semantics: `role="dialog" aria-modal="true" aria-label="Command palette"`, input `role="combobox" aria-expanded aria-controls="palette-listbox" aria-activedescendant`, list `role="listbox"` with `role="option"` + ids, ArrowDown/ArrowUp wrap, Enter runs active, Escape closes, backdrop click closes; focus input on open, restore previous focus on close; **focus trap**: on `Tab`/`Shift+Tab` while the dialog is open, compute focusable descendants (`button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])`, excluding disabled/hidden), prevent default and wrap last→first on Tab / first→last on Shift+Tab, and if focus somehow lands outside the dialog pull it back to the input; include a close button as a focusable element; lock body scroll while open; empty state text "No matching commands."

- [ ] **Step 1: Write failing filter tests**

`command-palette.test.ts`:
```ts
const commands: PaletteCommand[] = [
  { id: "nav-models", label: "Models", hint: "/models", group: "Navigate", keywords: ["ollama", "roles", "model management"] },
  { id: "nav-settings", label: "Settings", hint: "/settings", group: "Navigate", keywords: ["directories", "quiet hours", "dream"] },
  { id: "act-theme", label: "Toggle theme", group: "Actions", keywords: ["dark", "light"] }
];
expect(filterCommands(commands, "")).toEqual(commands);
expect(filterCommands(commands, "SET").map((c) => c.id)).toEqual(["nav-settings"]);
expect(filterCommands(commands, "model roles").map((c) => c.id)).toEqual(["nav-models"]);
expect(filterCommands(commands, "quiet")).toEqual([commands[1]]);
expect(filterCommands(commands, "zzzz")).toEqual([]);
```
Also assert `paletteCommands()` contains navigate entries for `/models` and `/settings` and no command ids prefixed with destructive verbs (`cancel`, `delete`, `remove`, `restore`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- apps/web/src/lib/command-palette.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement palette logic and component**

Implement `command-palette.ts`; build `CommandPalette` with the accessibility contract above, including the Tab/Shift+Tab focus trap and a labelled close button (`aria-label="Close command palette"`). Mount `<CommandPalette />` inside `AppShell` after `<main>`. CSS: fixed overlay, centered dialog `max-width: 560px`, listbox max-height with scroll, active option highlighted with `--accent-soft`, backdrop uses `--shadow-overlay`, no animation beyond `--transition-fast` (disabled under reduced motion). Ensure dialog closes when a command runs.

- [ ] **Step 4: Verify tests and typecheck**

Run: `pnpm test -- apps/web/src/lib/command-palette.test.ts && pnpm --filter @fuse/web typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/lib/command-palette.ts apps/web/src/lib/command-palette.test.ts apps/web/src/components/command-palette.tsx apps/web/src/components/app-shell.tsx apps/web/src/app/globals.css
git commit -m "feat: add keyboard command palette"
```

---

### Task 5: Chat integration (theme, palette, shell links, deep link)

**Files:**
- Modify: `apps/web/src/components/chat-workspace.tsx`
- Modify: `apps/web/src/app/globals.css` (chat-header action sizing, side links)

**Interfaces:**
- Consumes: `CommandPalette` (Task 4), `ThemeControl` (Task 2), `NAV_ITEMS` (Task 3).
- Produces: chat reads `?conversation=<id>` on mount and opens that conversation; header exposes ThemeControl; sidebar links include Models and Settings; skip link present.

- [ ] **Step 1: Add deep-link support and verify manually/with e2e later**

Change chat workspace:
- Add `<a className="skip-link" href="#main">Skip to content</a>` at top and give the chat panel/main landmark `id="main"` (chat root is `<main className="workspace">`; add `id="main"` and keep structure).
- Mount `<CommandPalette />` inside the component return (once), and render `<ThemeControl compact />` inside `.chat-header-actions`.
- Add Models and Settings links to `.side-links` using `NAV_ITEMS` (or explicit matching links) with hrefs `/models` and `/settings`.
- On mount, read `const id = new URLSearchParams(window.location.search).get("conversation"); if (id) void openConversation(id);` — guard against empty/oversized ids (>100 chars) and ignore if conversations fetch already opened one. Ensure `openConversation` is defined before the effect or referenced safely. Do not write a new history entry.

- [ ] **Step 2: Typecheck and existing tests**

Run: `pnpm --filter @fuse/web typecheck && pnpm test -- apps/web/src/lib`
Expected: PASS.

- [ ] **Step 3: Live regression check (chat)**

With web/worker/DB/Ollama running as in prior verification: open `/`, confirm message send/reply still works and Stop still returns composer promptly (~1s); confirm Models/Settings links render; open `/?conversation=<existing id>` and confirm it loads that conversation.

- [ ] **Step 4: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/components/chat-workspace.tsx apps/web/src/app/globals.css
git commit -m "feat: share theme, palette and deep links with chat"
```

---

### Task 6: Ollama running-model support

**Files:**
- Modify: `packages/ollama/src/mapping.ts`
- Modify: `packages/ollama/src/client.ts`
- Modify: `packages/ollama/src/index.ts`
- Modify: `packages/ollama/src/client.test.ts` (or add `mapping.test.ts`)

**Interfaces:**
- Consumes: existing `fetchJson`, `INVALID_RESPONSE_MESSAGE`.
- Produces:
  - `RunningModel { name: string; sizeBytes: number; sizeVramBytes: number; digest: string | null; expiresAt: string | null; parameterSize: string | null; quantization: string | null }`.
  - `OllamaPsResponseSchema`, `parseOllamaPsResponse(input: unknown): RunningModel[]`, `OllamaClient.listRunning(): Promise<RunningModel[]>` hitting `GET /api/ps`; re-export from `packages/ollama/src/index.ts`.

- [ ] **Step 1: Write failing tests**

In `packages/ollama/src/client.test.ts`:
```ts
it("lists running models from /api/ps and maps details", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    models: [{ name: "gpt-oss:20b", model: "gpt-oss:20b", size: 12000000000, size_vram: 9000000000, digest: "abc", expires_at: "2026-12-21T12:00:00Z", details: { parameter_size: "20.9B", quantization_level: "MXFP4" } }]
  }), { status: 200 }));
  const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
  const running = await client.listRunning();
  expect(running).toEqual([{ name: "gpt-oss:20b", sizeBytes: 12000000000, sizeVramBytes: 9000000000, digest: "abc", expiresAt: "2026-12-21T12:00:00.000Z", parameterSize: "20.9B", quantization: "MXFP4" }]);
  expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("/api/ps");
});
it("rejects malformed /api/ps payloads", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
  const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
  await expect(client.listRunning()).rejects.toThrow(/invalid response/i);
});
```
Additional cases, each asserting `listRunning()` rejects with `/invalid response/i`:
- `models: [{ name: "x", size: -1 }]` (negative size)
- `models: [{ name: "x", size: 1, expires_at: "not-a-date" }]` (malformed date string)
- `models: [{ name: "x", size: 1, expires_at: "2026-99-99T99:99:99Z" }]` (unparseable date)
And a valid case where `digest`, `expires_at`, `details` are omitted → mapped to `digest: null`, `expiresAt: null`, `parameterSize: null`, `quantization: null`; and a numeric `expires_at` (unix seconds) is normalized to ISO.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- packages/ollama/src/client.test.ts`
Expected: FAIL `client.listRunning is not a function`.

- [ ] **Step 3: Implement mapping and client method**

Before editing `packages/ollama/src/client.ts`, run `node .gitnexus/run.cjs impact "OllamaClient" --direction upstream --repo .` and report risk (expected broad chat/worker callers; change is additive). Add Zod schema: `models: z.array(z.object({ name: z.string().min(1), size: z.number().int().nonnegative(), size_vram: z.number().int().nonnegative().optional().default(0), digest: z.string().optional().nullable(), expires_at: z.union([z.string().min(1), z.number().finite().nonnegative()]).optional().nullable(), details: z.object({ parameter_size: z.string().nullable().optional(), quantization_level: z.string().nullable().optional() }).optional() }))`. In `parseOllamaPsResponse`, wrap the whole parse+mapping in try/catch and map every failure (including `normalizeTimestamp` throwing on malformed date strings) to `new Error(INVALID_RESPONSE_MESSAGE)`; a missing/null `expires_at` maps to null, otherwise `normalizeTimestamp` must produce a valid ISO string or the response is rejected. Normalize optional strings to null. `listRunning` calls `this.fetchJson<unknown>("/api/ps")` then parse.

- [ ] **Step 4: Run tests**

Run: `pnpm test -- packages/ollama/src/client.test.ts`
Expected: PASS including all existing Ollama tests.

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add packages/ollama/src
git commit -m "feat: list running Ollama models via /api/ps"
```

---

### Task 7: Model health logic and model APIs

**Files:**
- Create: `apps/web/src/lib/model-health.ts`
- Create: `apps/web/src/lib/model-health.test.ts`
- Create: `apps/web/src/app/api/v1/models/ps/route.ts`
- Create: `apps/web/src/app/api/v1/models/ps/route.test.ts`
- Create: `apps/web/src/app/api/v1/models/test/route.ts`
- Create: `apps/web/src/app/api/v1/models/test/route.test.ts`

**Interfaces:**
- Consumes: `OllamaClient.listRunning`, `RunningModel` (Task 6); `listModelRoles` (`@fuse/database`); `loadEnv` (`@fuse/config`); `isSameOriginMutation`; `ModelRoleNameSchema` (`@fuse/contracts`); shared role constants/helper from `@fuse/contracts/roles` (`MODEL_ROLE_NAMES`, `MODEL_ROLE_REQUIRED_CAPABILITIES`, `supportsRoleCapabilities`).
- Produces:
  - `model-health.ts`: `type MemoryPressure = "low" | "elevated" | "high"`; `classifyMemoryPressure(loadedBytes: number, totalBytes: number): MemoryPressure` (≥0.7 high, ≥0.4 elevated, else low; totalBytes ≤0 → low); `parameterBillions(parameterSize: string | null): number` ("566.70M"→0.5667, "20.9B"→20.9, invalid→0); `isLargeModel(model: { parameterSize: string | null; sizeBytes: number }): boolean` (param ≥13 OR sizeBytes ≥ 8*1024^3); `buildModelWarnings(running: Array<{ name: string; parameterSize: string | null; sizeBytes: number }>, pressure: MemoryPressure): string[]` (warning when >2 large loaded models, naming them; warning when pressure is high); `sortInstalledModels(models): T[]` (tool-capable first, then locale name, non-mutating).
  - `@fuse/contracts/roles`: shared role names, labels, required capabilities and capability-support helper used by the database repository, routes, Setup and Model Manager.
  - `GET /api/v1/models/ps` → `{ models, totalSizeBytes, totalVramBytes, systemMemoryBytes, pressure, warnings }`; on failure 503 `OLLAMA_OFFLINE` `{ error: { code, message } }`.
  - `POST /api/v1/models/test` body exactly one of `{ role }` or `{ model }` → `{ ok: true, model, role?, latencyMs, reply }`; errors as spec §7: 403 `CROSS_ORIGIN`, 422 `INVALID_MODEL_TEST`, 422 `MODEL_ROLE_UNASSIGNED`, 422 `MODEL_NOT_TESTABLE` (role without `completion` capability, e.g. embedding/vision), 422 `MODEL_NOT_FOUND` (missing model), 502 `MODEL_TEST_FAILED` (timeout or other failure), 503 `OLLAMA_OFFLINE` (connection refused/offline errors), 503 `DATABASE_UNAVAILABLE` (role lookup failure). Test prompt `"Reply with the single word OK."`; messages `[{ role: "user", content: prompt }]`; `signal: AbortSignal.timeout(15_000)`; `reply = result.content.trim().slice(0, 200)`.
  - Existing `GET/PUT /api/v1/models/roles`: strict unique-role payload, single-role saves supported and audited, enabled incompatible assignments rejected, disabled incompatible assignments allowed, sanitized 503s.

- [ ] **Step 1: Write failing model-health tests**

`model-health.test.ts`:
```ts
expect(classifyMemoryPressure(0, 0)).toBe("low");
expect(classifyMemoryPressure(39, 100)).toBe("low");
expect(classifyMemoryPressure(40, 100)).toBe("elevated");
expect(classifyMemoryPressure(70, 100)).toBe("high");
expect(parameterBillions("566.70M")).toBeCloseTo(0.5667, 3);
expect(parameterBillions("20.9B")).toBeCloseTo(20.9);
expect(parameterBillions("nonsense")).toBe(0);
expect(isLargeModel({ parameterSize: "14B", sizeBytes: 1 })).toBe(true);
expect(isLargeModel({ parameterSize: "7B", sizeBytes: 8 * 1024 ** 3 })).toBe(true);
expect(isLargeModel({ parameterSize: "7B", sizeBytes: 4 * 1024 ** 3 })).toBe(false);
const warnings = buildModelWarnings([
  { name: "a", parameterSize: "14B", sizeBytes: 0 }, { name: "b", parameterSize: "20B", sizeBytes: 0 }, { name: "c", parameterSize: "32B", sizeBytes: 0 }
], "elevated");
expect(warnings).toHaveLength(1);
expect(warnings[0]).toContain("a");
expect(warnings[0]).toContain("b");
expect(warnings[0]).toContain("c");
expect(buildModelWarnings([], "high")[0]).toMatch(/memory pressure/i);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- apps/web/src/lib/model-health.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement model-health**

Implement the four exported functions as specified.

- [ ] **Step 4: Write failing route tests**

`models/ps/route.test.ts`: `vi.mock("@fuse/ollama", ...)`, `vi.mock("@fuse/config", () => ({ loadEnv: () => ({ OLLAMA_BASE_URL: "http://127.0.0.1:11434" }) }))`. Tests:
- returns 200 with models/totals/pressure/warnings when `listRunning` resolves two models (assert totalSizeBytes sum, pressure from `os.totalmem` unpredictable → assert pressure is one of low/elevated/high and warnings array).
- returns 503 `OLLAMA_OFFLINE` when `listRunning` rejects; response text does not contain `127.0.0.1`.

`models/test/route.test.ts`: mock `OllamaClient` class constructor returning `{ chat: chatMock }`, mock `listModelRoles`, `loadEnv`. Request helper with `origin: "http://localhost:3210"`.
- role test: roles include primary configured `modelName: "m1"`, chat resolves `{ content: "OK" }` → 200 `{ ok: true, model: "m1", role: "primary", latencyMs: number, reply: "OK" }`; assert `chat` called with model `/^m1$/`, one user message, and an AbortSignal (third arg).
- model test: body `{ model: "m2" }` → 200, no role property.
- unassigned role → 422 `MODEL_ROLE_UNASSIGNED`, chat not called.
- embedding role → 422 `MODEL_NOT_TESTABLE`.
- both role and model or neither → 422 `INVALID_MODEL_TEST`.
- cross-origin → 403 `CROSS_ORIGIN`.
- truncated reply: content `"x".repeat(500)` → reply length 200.
- chat rejects with timeout/Error → 502 `MODEL_TEST_FAILED`; chat rejects with `"Ollama returned status 404."` → 422 `MODEL_NOT_FOUND`; chat rejects with connection failure / `fetch failed` → 503 `OLLAMA_OFFLINE`.

`models/roles/route.test.ts`: GET returns stored roles; PUT saves/audits only supplied roles, allows a disabled incompatible assignment, rejects an enabled incompatible assignment with 422 `MODEL_CAPABILITY_MISMATCH`, rejects invalid/duplicate/empty/unknown payloads with 422 `INVALID_ROLES`, rejects cross-origin with 403, and maps failures to sanitized 503.

- [ ] **Step 5: Run route tests to verify they fail**

Run: `pnpm test -- apps/web/src/app/api/v1/models`
Expected: FAIL routes not found.

- [ ] **Step 6: Implement both routes**

- [ ] **Step 7: Run tests and typecheck**

Run: `pnpm test -- apps/web/src/lib/model-health.test.ts apps/web/src/app/api/v1/models && pnpm --filter @fuse/web typecheck`

`ps/route.ts` imports `totalmem` from `node:os`. `test/route.ts` uses `z.object({ role: ModelRoleNameSchema.optional(), model: z.string().trim().min(1).max(200).optional() }).strict().refine(v => Boolean(v.role) !== Boolean(v.model))`, uses `MODEL_ROLE_REQUIRED_CAPABILITIES`/`supportsRoleCapabilities` from `@fuse/contracts/roles` instead of duplicate maps, and rejects non-completion roles. Error mapping: timeout/cancel → 502 `MODEL_TEST_FAILED`; `status 404` → 422 `MODEL_NOT_FOUND`; connection/offline → 503 `OLLAMA_OFFLINE`; other failures → 502 `MODEL_TEST_FAILED`. Ensure no error message from the Ollama base URL leaks.
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/lib/model-health.ts apps/web/src/lib/model-health.test.ts apps/web/src/app/api/v1/models/ps apps/web/src/app/api/v1/models/test
git commit -m "feat: add running model and test request APIs"
```

---

### Task 8: Model Management page

**Files:**
- Create: `apps/web/src/app/models/page.tsx`
- Create: `apps/web/src/components/model-manager.tsx`
- Modify: `apps/web/src/app/globals.css` (models styles, reuse tokens)

**Interfaces:**
- Consumes: `AppShell` (Task 3), `ThemeControl` not needed, `GET /api/v1/models`, `GET /api/v1/models/roles`, `PUT /api/v1/models/roles`, `GET /api/v1/models/ps`, `POST /api/v1/models/test`, `GET /api/v1/status`, `model-health` pure helpers (`sortInstalledModels`) and shared role names/labels/capabilities/helper from `@fuse/contracts/roles` (Task 7), shared `ui-states` components (Task 11).
- Produces: `/models` page rendering `<ModelManager />`; heading `Model Management`; sections with headings `Connection`, `Installed models`, `Running models`, `Model roles`, `Test request`.

- [ ] **Step 1: Build page shell and data loading** (use shared `LoadingBlock`, `ErrorNotice` and `EmptyState` components; per-role saved/error feedback stays role-scoped)

`app/models/page.tsx`:
```tsx
import ModelManager from "../../components/model-manager";
export default function ModelsPage() { return <ModelManager />; }
```

`model-manager.tsx` (`"use client"`):
- State per section: `installed: ModelInfo[] | null`, `installedError`, `roles: Role[]`, `rolesError`, `running: PsResponse | null`, `runningError`, `status`, `testResult`, `testError`, `pending`.
- `refresh()` loads in parallel with `Promise.allSettled`-style independent handling so one failure does not blank the page; normalize roles across the 5 role names using defaults `{ role, modelName: null, enabled: true, requiredCapabilities }`.
- Installed model card: use `sortInstalledModels` so tool-capable models sort first then by name; list name, `parameterSize`, `quantization`, `contextLength` ("8,192 tokens" or "Context unknown"), capability badges, size formatted GiB/MiB. Empty state: "No models are installed in Ollama." Offline state: use error message + retry.
- Running card: show `pressure` badge (Low/Elevated/High), loaded count, total size/VRAM vs system memory, list with name, parameter size, size/Vram, expires time, and warnings list. Offline error shown in-card.
- Roles card: per role `<select aria-label={label}>` with compatible models (`supportsRoleCapabilities`), an enabled checkbox independent of model selection, and a per-role save button whose accessible name is `Save <role label>`. Keep current assignment as an option flagged "incompatible" when it fails capabilities. Each save sends only `{ roles: [{ role, modelName, enabled }] }` for that role to `PUT /api/v1/models/roles`; show role-scoped success (`<role label> saved.`) or error without discarding edits in other roles. Assignment warning banner when `missingRoles` from `/api/v1/status` is non-empty: names missing roles and notes chat-only mode when primary lacks tools. (No invented warnings beyond installed-vs-capability.)
- Test card: select role (only primary/fast/memory) or model, "Run test" button calls `POST /api/v1/models/test`; pending disables; success shows model, `latencyMs`, and reply; error shows message. Clear result on new run.
- Loading: each section shows a status line while its data is null and no error; use `role="status"` for loading and `role="alert"` for errors.

- [ ] **Step 2: Add CSS**

Add `.models-page`, `.models-content`, `.models-grid`, `.model-card`, `.model-badges`, `.model-badge`, `.pressure-low/elevated/high`, `.model-warning`, `.test-result`, responsive single-column at ≤820px. Tokens only.

- [ ] **Step 3: Typecheck and build check**

Run: `pnpm --filter @fuse/web typecheck`
Expected: PASS. Start dev server or rely on Task 12 e2e for render check; at minimum `pnpm build` in Task 13.

- [ ] **Step 4: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/app/models apps/web/src/components/model-manager.tsx apps/web/src/app/globals.css
git commit -m "feat: add Model Management workspace"
```

---

### Task 9: Settings API (aggregate read, patch, roots)

**Files:**
- Modify: `packages/memory/src/schedule.ts`, `packages/memory/src/index.ts` (export quiet-hours setting key; use it in existing service)
- Create: `apps/web/src/lib/settings.ts`
- Create: `apps/web/src/lib/settings.test.ts`
- Create: `apps/web/src/app/api/v1/settings/route.ts`
- Create: `apps/web/src/app/api/v1/settings/route.test.ts`
- Create: `apps/web/src/app/api/v1/settings/roots/route.ts`
- Create: `apps/web/src/app/api/v1/settings/roots/route.test.ts`
- Create: `tests/integration/settings-api.test.ts`

**Interfaces:**
- Consumes: `loadEnv`; `db`, `listApprovedRoots` (`@fuse/database`); `getProactivityQuietHours`, `ProactivityQuietHoursSchema`, `getMemoryDreamSchedule`, `MemoryDreamScheduleSchema`, `MEMORY_DREAM_SCHEDULE_KEY`, `PROACTIVITY_QUIET_HOURS_KEY` (`@fuse/memory`); `isSameOriginMutation`.
- Produces:
  - `packages/memory`: `PROACTIVITY_QUIET_HOURS_KEY = "proactivity.quietHours"` exported and used by `getProactivityQuietHours`/`setProactivityQuietHours`.
  - `lib/settings.ts`: `SettingsResponse` type matching design §6.6 plus `latestScheduledRun`, `activeDreamRun` and `updatedAt` (latest `AppSetting.updatedAt` for quiet hours/dream schedule, or null); `limits.ollamaEndpoint` is sanitized via `sanitizeOllamaEndpoint` to origin-only (`scheme://host:port`) with malformed/non-HTTP values reporting `"Configured endpoint"` and never returning `ollamaBaseUrl`, credentials, path, query or fragment. `roots` rows are `{ id, path, label, mode, updatedAt: string }` from DB metadata only (no `fs` import, no existence probing); `buildApprovedRoots(): Promise<SettingsResponse["roots"]>` maps `listApprovedRoots()`; `buildSettingsResponse(): Promise<SettingsResponse>`.
  - `GET /api/v1/settings` → 200 `SettingsResponse`; failure → 503 `{ error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." } }`.
  - `PATCH /api/v1/settings` body `{ quietHours?: { enabled, start, end }, dreamSchedule?: { enabled, intervalHours, lookbackDays, batchLimit } }` strict, at least one key, all fields required within each provided object. Wrong origin → 403 `CROSS_ORIGIN`. Invalid → 422 `INVALID_SETTINGS` with message "Quiet hours require enabled, start and end in HH:mm. The dream schedule requires an interval of 1–720 hours, a lookback of 1–31 days and a batch limit of 1–20." After validation, run one `db.$transaction(async (tx) => { ... })` that, for each provided setting, upserts `tx.appSetting` (key from `@fuse/memory`, value as JSON) and creates its audit row with `tx.auditEvent.create` (`actor: "user"`, `targetType: "app_setting"`, action/targetId `proactivity_quiet_hours_updated`/`proactivity.quietHours` and `memory_dream_schedule_updated`/`memory.dream.schedule`, metadata = saved value). If the transaction throws, nothing is committed and the route returns 503 `SETTINGS_UNAVAILABLE`; no swallowed audit errors. On commit, return refreshed `buildSettingsResponse()`; if that reload fails after commit, return 200 `{ saved, warning }` with the committed values and warning "Settings were saved, but the latest settings could not be reloaded. Refresh before making further changes." Dedicated quiet-hours/dream-schedule routes keep `INVALID_QUIET_HOURS`/`INVALID_DREAM_SCHEDULE`; aggregate settings uses `INVALID_SETTINGS`.
  - `GET /api/v1/settings/roots` → `SettingsResponse["roots"]`.

- [ ] **Step 1: Write failing helper/route tests**

`settings/route.test.ts` mocks modules (`@fuse/database` with `db.$transaction`, `db.dreamRun`, `db.agentRun?` as needed, `listApprovedRoots`; `@fuse/memory` schemas/keys/getters; `@fuse/config`; `@fuse/observability` if imported). Mock `db.$transaction` to invoke the callback with a fake `tx` exposing `appSetting.upsert` and `auditEvent.create`. Assert:
- GET returns aggregate with `directories.memory`, `limits.workerConcurrency`, `limits.ollamaEndpoint` (sanitized origin only, no `ollamaBaseUrl` or secret), `updatedAt`, `roots` (no `exists` property), `quietHours`, `dreamSchedule` when helpers resolve.
- GET maps thrown error to 503 `SETTINGS_UNAVAILABLE`.
- PATCH with only `quietHours`: transaction runs; `tx.appSetting.upsert` called once with key `"proactivity.quietHours"` and the parsed value; `tx.auditEvent.create` called once with action `proactivity_quiet_hours_updated`, targetType `app_setting`, targetId `proactivity.quietHours`, metadata equal to the value; no dream upsert/audit.
- PATCH with only `dreamSchedule`: key `"memory.dream.schedule"`, audit `memory_dream_schedule_updated`; no quiet-hours calls.
- PATCH with both valid: transaction contains both upserts and both audit creates.
- PATCH `{ quietHours: valid, dreamSchedule: { ...valid, intervalHours: 0 } }` → 422 `INVALID_SETTINGS` and `db.$transaction` not called.
- PATCH `{}` and `{ extra: true }` and partial quiet hours (missing `start`) → 422, transaction not called.
- PATCH cross-origin → 403, transaction not called.
- Transaction rejects (simulating setting or audit write failure) → 503 `SETTINGS_UNAVAILABLE` and, because no post-transaction success response is returned, the response does not claim settings were saved. (Atomicity itself is guaranteed by passing both writes through one `$transaction` and is verified against real Postgres in the integration test.)
- Post-commit aggregate read fails → 200 `{ saved: <committed subset>, warning: "..." }`, not 503; the response does not contain the aggregate's directories/limits.

`settings/roots/route.test.ts`: `listApprovedRoots` mocked to return rows with ISO-serializable `updatedAt`; GET returns rows sorted as returned, containing `{ id, path, label, mode, updatedAt }` and no `exists` key; does not import/read the filesystem.

`lib/settings.test.ts`: `buildApprovedRoots` (with `@fuse/database` mocked to return rows) maps fields and converts `updatedAt` to ISO; no `node:fs` usage.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- apps/web/src/lib/settings.test.ts apps/web/src/app/api/v1/settings`
Expected: FAIL module not found.

- [ ] **Step 3: Export the quiet-hours key from `@fuse/memory`**

Before editing `schedule.ts`, run `node .gitnexus/run.cjs impact "setProactivityQuietHours" --direction upstream --repo .` and `node .gitnexus/run.cjs impact "getProactivityQuietHours" --direction upstream --repo .`; report callers/risk. Add `export const PROACTIVITY_QUIET_HOURS_KEY = "proactivity.quietHours";`, replace the two literals in `getProactivityQuietHours`/`setProactivityQuietHours`, re-export from `packages/memory/src/index.ts`. Update `/api/v1/proactivity/quiet-hours/route.ts` audit targetId to use the constant (optional consistency) and update `tests/integration/settings-api.test.ts` cleanup import.

- [ ] **Step 4: Implement helpers and routes**

`buildApprovedRoots` maps DB rows only: `{ id, path, label, mode, updatedAt: record.updatedAt.toISOString() }` (no filesystem access). `buildSettingsResponse` loads env, quiet hours, dream schedule, roots, the two dream run queries (`latestScheduledRun`, `activeDreamRun`) and the latest `appSetting.updatedAt` for the two setting keys in parallel; if any rejects, let the GET route map to 503, and the PATCH route return the 200 `{ saved, warning }` response after a committed transaction. `limits` uses `ollamaEndpoint: sanitizeOllamaEndpoint(env.OLLAMA_BASE_URL)` instead of exposing `ollamaBaseUrl`. PATCH handler: origin check; parse body strictly with explicit Zod schemas (`quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(/^([01]\\d|2[0-3]):[0-5]\\d$/), end: z.string().regex(/^([01]\\d|2[0-3]):[0-5]\\d$/) }).strict()`, `dreamSchedule: z.object({ enabled: z.boolean(), intervalHours: z.number().int().min(1).max(720), lookbackDays: z.number().int().min(1).max(31), batchLimit: z.number().int().min(1).max(20) }).strict()`, top-level `.strict()` + refine at least one key), then re-validate each provided value with `ProactivityQuietHoursSchema`/`MemoryDreamScheduleSchema`; validate everything before starting the transaction. Track the committed subset while building an ordered update list, then run `await db.$transaction(async (tx) => { for (const update of updates) { await tx.appSetting.upsert({ where: { key: update.key }, update: { value: update.value as never }, create: { key: update.key, value: update.value as never } }); await tx.auditEvent.create({ data: { actor: "user", action: update.action, targetType: "app_setting", targetId: update.key, metadata: update.value as never } }); } })`. Catch transaction errors → 503 `SETTINGS_UNAVAILABLE`; after commit try `buildSettingsResponse()` and, if reload fails, return 200 `{ saved, warning }`.

- [ ] **Step 5: Write integration test**

`tests/integration/settings-api.test.ts` (pattern from `memory-dream-schedule-api.test.ts`):
- beforeEach: delete app settings `proactivity.quietHours` and `memory.dream.schedule`; delete approved roots whose label starts `"Phase 7 Test"`; delete dream runs.
- GET returns defaults and env directories/limits, roots metadata.
- PATCH valid quiet hours + dream schedule → 200; both `AppSetting` rows persisted; two audit rows exist with the right actions/targetIds/metadata; returned aggregate reflects the saved values.
- PATCH invalid combo leaves both settings absent/default and creates no audit rows.
- PATCH transaction failure test: force failure by mocking/spying `db.$transaction` to reject for one call in a unit-level test (integration keeps to real writes); integration instead verifies a follow-up valid PATCH after an invalid one still works.
- `GET /api/v1/settings/roots` includes a created approved root row (created directly with `db.approvedRoot.create`, any temp path string; no filesystem check) and its response has no `exists` field.
- cleanup: delete settings, test roots and audits created in the test (by recorded ids) after each test and afterAll so tests remain order-independent; `db.$disconnect()`.
- GET asserts sanitized `limits.ollamaEndpoint` matches `sanitizeOllamaEndpoint(env.OLLAMA_BASE_URL)`, has no `ollamaBaseUrl`, and `updatedAt` is null before writes and an ISO timestamp after a PATCH.

- [ ] **Step 6: Run unit + integration tests**

Run: `pnpm test -- apps/web/src/lib/settings.test.ts apps/web/src/app/api/v1/settings`
Run: `DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm vitest run -c vitest.integration.config.ts tests/integration/settings-api.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add packages/memory/src/schedule.ts packages/memory/src/index.ts apps/web/src/lib/settings.ts apps/web/src/lib/settings.test.ts apps/web/src/app/api/v1/settings apps/web/src/app/api/v1/proactivity/quiet-hours/route.ts tests/integration/settings-api.test.ts
git commit -m "feat: add transactional settings aggregate and roots APIs"
```

---

### Task 10: Settings page

**Files:**
- Create: `apps/web/src/app/settings/page.tsx`
- Create: `apps/web/src/components/settings-workspace.tsx`
- Modify: `apps/web/src/app/globals.css` (settings styles)

**Interfaces:**
- Consumes: `AppShell` (Task 3), `GET/PATCH /api/v1/settings`, `GET /api/v1/settings/roots` (Task 9); no bootstrap or filesystem calls.
- Produces: `/settings` page rendering `<SettingsWorkspace />`; headings `Settings`, `Directories`, `Approved roots`, `Agent limits`, `Quiet hours`, `Dream schedule`.

- [ ] **Step 1: Implement page and workspace**

`app/settings/page.tsx` renders `<SettingsWorkspace />`.

`settings-workspace.tsx` (`"use client"`):
- Load `GET /api/v1/settings`; loading status, error alert with Retry.
- **Directories** card: read-only display of `directories.memory`, `directories.workspace` in monospace; note "Set in `.env`, read-only here." Link to `/setup` for directory readiness/initialisation.
- **Approved roots** card: read-only list/table of roots from database metadata (label, path, mode, updated time). No existence/readiness badges and no bootstrap buttons; note "Root changes and directory readiness are managed in Setup." with a link to `/setup`.
- **Agent limits** card: read-only list of env limits from `limits` (worker concurrency, max agent steps, context token budget, artifact retention days, approval TTL hours, web port, DB port, sanitized Ollama endpoint labelled "Ollama endpoint") labelled as environment values requiring restart.
- **Quiet hours** form: checkbox "Enable quiet hours", two `<input type="time">` labelled Start/End, "Save quiet hours" button → `PATCH /api/v1/settings` `{ quietHours }`; client validates HH:mm before sending; success/error status.
- **Dream schedule** form: checkbox Enable, number inputs Interval (hours), Lookback (days), Batch limit (1–20) with labels; "Save dream schedule" → PATCH `{ dreamSchedule }`; show latestScheduledRun status/summary/time and activeDreamRun indicator when present; link to `/memory`; success/error status.
- **Models** link card: link to `/models` ("Manage model roles").
- All save buttons disable while pending; success in `role="status"`, failure in `role="alert"`. Update local state from PATCH response (full aggregate). Saving one form preserves unsaved edits in the other form. When PATCH returns `{ saved, warning }`, apply only the committed form values locally and show the warning without treating it as a full aggregate. Use shared `LoadingBlock`, `ErrorNotice` and `EmptyState` components.

- [ ] **Step 2: Add CSS**

`.settings-page`, `.settings-content`, `.settings-grid`, `.settings-card`, `.settings-kv`, `.settings-form-row`, `.settings-note`, responsive single-column ≤820px, tokens only.

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @fuse/web typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/app/settings apps/web/src/components/settings-workspace.tsx apps/web/src/app/globals.css
git commit -m "feat: add Settings workspace"
```

---

### Task 11: Completed Command Center

**Files:**
- Modify: `apps/web/src/components/command-center.tsx` (substantially rewrite; keep endpoint usage)
- Create: `apps/web/src/components/ui-states.tsx` (shared `LoadingBlock`, `EmptyState`, `ErrorNotice`, `Badge`, `PartialNotice`)
- Modify: `apps/web/src/app/globals.css` (command center sections, composer styles)

**Interfaces:**
- Consumes: `AppShell` (Task 3), `NAV_ITEMS` (Task 3), existing APIs: `GET /api/v1/status`, `GET /api/v1/tasks?status=PENDING|RUNNING`, `GET /api/v1/proactivity/reminders`, `GET /api/v1/proactivity/notifications`, `PUT /api/v1/proactivity/notifications`, `POST /api/v1/conversations`, `POST /api/v1/conversations/:id/messages`, `GET /api/v1/memory/dream/schedule`.
- Produces: Command Center sections with headings `Command Center`, `Ask FUSE`, `System health`, `Active tasks`, `Reminders`, `Notifications`, `Recent memory activity`, `Quick actions`; composer navigates to `/?conversation=<id>`.

- [ ] **Step 1: Create shared state components**

`ui-states.tsx` exports:
```tsx
export function LoadingBlock({ label }: { label: string }) // <p role="status" className="ui-loading">{label}</p>
export function EmptyState({ title, detail }: { title: string; detail?: string })
export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) // role="alert", Retry button when onRetry
export function PartialNotice({ message }: { message: string })
export function Badge({ tone, children }: { tone: "neutral" | "success" | "warning" | "danger" | "info"; children: React.ReactNode })
```
Add minimal CSS.

- [ ] **Step 2: Rewrite Command Center with independent section states**

Implementation outline:
- `useState` buckets: `status`, `statusError`, `tasks` (`{ pending, running }`), `tasksError`, `reminders`, `remindersError`, `notifications`, `notificationsError`, `dream`, `dreamError`, `composer`, `composerPending`, `composerError`.
- `refresh()` fetches each source independently inside its own try/catch so partial failures show per-section `ErrorNotice` while others render. Use `cache: "no-store"`. Poll every 10s but skip when `document.hidden` (check in interval callback and on `visibilitychange` to refresh on visible).
- Greeting: local hour <12 morning, <18 afternoon, else evening; show weekday + date via `toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })`. Heading remains `Command Center` for e2e.
- Composer form: `<label htmlFor="command-composer">Ask FUSE</label>` textarea labelled "Ask FUSE anything", submit button "Send to chat" disabled when blank/pending. On submit: `POST /api/v1/conversations` (no body) → get `id`; then `POST /api/v1/conversations/${id}/messages` with headers `Content-Type: application/json` and body `JSON.stringify({ content })` (route accepts 202 with `{ userMessage, run }`; `skills` is optional). On success `window.location.assign(\`/?conversation=${encodeURIComponent(id)}\`)`. If message post fails, keep error with link `<a href={\`/?conversation=${id}\`}>Open the conversation</a>`; don't lose the text.
- Health: reuse readiness cards for Database, Ollama, Worker, Memory directory, Workspace + installed models + memory files; badges Ready/Needs attention; missing roles alert with links `/setup` and `/models`; link to `/models`.
- Active tasks: show up to 5 from pending+running sorted by updatedAt/createdAt if present (fallback order), title/status/priority, link to `/tasks`; empty "No active tasks."
- Reminders: filter `status === "ACTIVE"`, sort dueAt/createdAt ascending (nulls last), up to 5 with title, due date/message, link `/automation`; empty "No active reminders."
- Notifications: unread only (`!read`), up to 5, show severity (if field exists), title/message, timestamp, "Mark read" button calling PUT `{ id, read: true }` then locally remove and decrement; error inline; link `/automation`; empty "No unread notifications."
- Memory activity: show `status.recentAudit` (existing) plus dream state (`activeDreamRun` running label / `latestScheduledRun` status + completed time) and memory file count; link `/memory`; empty audit state.
- Quick actions: links to New chat `/`, Tasks `/tasks`, Memory `/memory`, Automation `/automation`, Models `/models`, Settings `/settings`.
- Keep `AppShell active="/command-center" className="command-page"`.

- [ ] **Step 3: CSS**

Command layout: composer card full width; two-column grid of sections collapsing to one column ≤820px; cards use tokens; form controls token-styled; badge tones.

- [ ] **Step 4: Typecheck and existing tests**

Run: `pnpm --filter @fuse/web typecheck && pnpm test`
Expected: PASS.

- [ ] **Step 5: Live check of composer and sections**

With local services running: open `/command-center`, confirm health/tasks/reminders/notifications/audit render; type "Reply with OK" in composer and submit; confirm navigation to `/?conversation=<id>` and that chat shows the user message and gets a reply; verify no console errors.

- [ ] **Step 6: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src/components/command-center.tsx apps/web/src/components/ui-states.tsx apps/web/src/app/globals.css
git commit -m "feat: complete Command Center with composer and live sections"
```

---

### Task 12: Accessibility, states and motion sweep; end-to-end specs

**Files:**
- Modify: `apps/web/src/components/*.tsx` where missing skip link/labels/status (audit existing workspaces; minimal patches)
- Modify: `apps/web/src/app/globals.css` (focus-visible, reduced-motion, overflow fixes)
- Modify: `tests/e2e/shell.spec.ts`
- Create: `tests/e2e/phase7.spec.ts`

**Interfaces:**
- Consumes: all prior tasks.
- Produces: e2e coverage for shell links, palette, theme persistence, `/models`, `/settings`, Command Center sections, mobile nav/no-overflow.

- [ ] **Step 1: Audit and patch accessibility/states**

Checklist across `command-center`, `model-manager`, `settings-workspace`, `site-header`, `chat-workspace`, and existing workspaces:
- One `<main id="main">` per page; heading hierarchy has one `<h1>`; header/nav landmarks labelled.
- Interactive controls have accessible names; icon-only buttons (menu, palette trigger, theme options) have `aria-label`; nav active has `aria-current`.
- Global `:focus-visible` outline uses `var(--focus-ring)` with offset; verify not suppressed.
- Async areas use `role="status"`/`role="alert"`; pending buttons disabled and show pending text.
- Palette handles Tab/Shift+Tab focus trapping (wrapping inside the dialog), Escape, and focus restore; mobile nav handles Escape/focus restore and closes on navigation.
- `prefers-reduced-motion` covers all newly added transitions (palette, drawer, cards, badges).
- No horizontal scroll at 390px: add `overflow-x: hidden` only where needed, verify via e2e.
- Patch only obvious gaps in existing screens (e.g. missing `aria-label` on search inputs/buttons if found); do not redesign.

- [ ] **Step 2: Update existing e2e shell spec**

Keep existing assertions; add:
```ts
await expect(page.getByRole("link", { name: "Models" })).toHaveAttribute("href", "/models");
await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
```
Note existing test "chat shell links to foundation workspaces" uses `getByRole("link", { name: /Command Center/ })` — header now has it; ensure no duplicate accessible names in strict mode (sidebar side-links also have Command Center). Since chat shows sidebar link and header not present on chat, okay. On workspace pages only header.

- [ ] **Step 3: Add `tests/e2e/phase7.spec.ts`**

Tests:
1. Command palette: goto `/`, press `ControlOrMeta+k`, expect dialog `Command palette` visible, fill combobox with "settings", press Enter, expect URL `/settings`; then press Escape on open palette and expect it hidden and focus back on the opener/trigger.
1b. Palette does not hijack typing: goto `/`, click textbox `Message FUSE`, type `hello world`; expect dialog `Command palette` not visible and textbox value `hello world`; press `ControlOrMeta+k`, expect dialog visible; press Escape, expect dialog hidden and textbox still contains `hello world`.
1c. Palette focus trap: open palette from the header "Command palette" button; press `Tab` repeatedly (at least 5 times) and after each press assert the dialog contains `document.activeElement`; press `Shift+Tab` at least 3 times and assert focus stays inside the dialog; press Escape and expect focus restored to the "Command palette" trigger.
2. Theme persistence: goto `/settings`, click `getByRole("radio", { name: "Light" })`, expect `html[data-theme="light"]`, reload, expect still `light`. Then click `getByRole("radio", { name: "Dark" })` to leave state deterministic.
3. Models page: goto `/models`, expect heading `Model Management` and headings `Connection`, `Installed models`, `Running models`, `Model roles`, `Test request` visible.
4. Settings page: goto `/settings`, expect heading `Settings`, text for memory directory/labels `Directories`, `Approved roots`, `Agent limits`, `Quiet hours`, `Dream schedule`.
5. Command Center sections: goto `/command-center`, expect headings `Command Center`, `System health`, `Active tasks`, `Reminders`, `Notifications`, `Recent memory activity`, `Quick actions`, and textbox `Ask FUSE anything`.
6. Mobile nav: set viewport 390×844, goto `/command-center`, click button `Menu`, scope to `page.getByRole("navigation", { name: "Primary" })`, expect link `Models` visible, click it, URL `/models`, menu closes; assert `document.documentElement.scrollWidth <= window.innerWidth + 1` on `/`, `/command-center`, `/models`, `/settings`. (Scope link queries to the primary nav/header because Command Center quick actions also link to `/models`.)
7. Skip link: goto `/models`, press Tab, expect `Skip to content` focused/visible; Enter moves focus to `#main`.

Focus trap test example (test 1c):
```ts
test("command palette traps focus and restores it", async ({ page }) => {
  await page.goto("/command-center");
  const trigger = page.getByRole("button", { name: "Command palette" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
```

- [ ] **Step 4: Run e2e**

Ensure local Postgres (and web dev server via Playwright webServer) available. Run: `pnpm test:e2e`
Expected: all pass (data-dependent specs may require DB; if Ollama offline, models specs remain valid because headings/sections still render).

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add apps/web/src tests/e2e
git commit -m "test: add Phase 7 accessibility and e2e coverage"
```

---

### Task 13: Full verification and phase report

**Files:**
- Modify: `docs/phase-reports/phase-7.md` (create)

- [ ] **Step 1: Run the full suite**

Run:
```bash
pnpm typecheck
pnpm test
DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test" pnpm test:integration
pnpm build
pnpm test:e2e
```
Expected: all pass. Record exact counts (unit files/tests, integration files/tests, e2e tests).

- [ ] **Step 2: Live UI verification**

With web/worker/DB/Ollama running:
- Dark and light screenshots/manual review of `/`, `/command-center`, `/models`, `/settings`, `/tasks`, `/memory`, `/skills`, `/mcp`, `/automation`, `/setup`; note any contrast/overflow issues and fix.
- Chat regression: send message → reply; active cancel → composer returns quickly, no stuck "thinking".
- Palette, mobile drawer at 390px, theme persistence across reload, model test request success + offline error behavior, settings save round-trip with audit event, Command Center composer → chat.
- Focus/contrast spot checks (Tab order, skip link, dialog focus).

- [ ] **Step 3: GitNexus change check**

Run: `node .gitnexus/run.cjs detect-changes --scope all --repo .`
Expected: no `partial`/`truncated`; review any risk notes and confirm coverage.

- [ ] **Step 4: Write `docs/phase-reports/phase-7.md`**

Follow the structure of `docs/phase-reports/phase-6.md`: what shipped, files/areas, verification results with counts, live checks, deviations/deferred items (approved-root POST, backup/restore, icon rail, Phosphor/fonts, native notifications), known limitations.

- [ ] **Step 5: Commit**

```bash
node .gitnexus/run.cjs detect-changes --scope all --repo .
git add docs/phase-reports/phase-7.md
git commit -m "docs: add Phase 7 completion report"
```
