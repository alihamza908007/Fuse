# UI Layout Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify spacing, layout, and borders across all pages and chat surfaces using semantic tokens only.

**Architecture:** CSS consolidation in `apps/web/src/app/globals.css` (token additions, unified container widths/top margins, card language, micro-label step-ups, chat welcome fix) plus two small JSX changes in `task-center.tsx` (heading class rename, conditional detail panel). New E2E coverage in `tests/e2e/layout-polish.spec.ts`.

**Tech Stack:** Next.js App Router, React client components, custom semantic-token CSS in `globals.css`, Playwright E2E with route interception.

**Spec:** `docs/superpowers/specs/2026-12-28-ui-layout-polish-design.md`

## Global Constraints

- No Tailwind, no new dependencies, no raw hex colors outside the token blocks in `apps/web/src/app/globals.css`.
- All colors/spacing/radii come from existing semantic tokens plus the new `--shadow-card` token defined in `:root` and `[data-theme="light"]`.
- Preserve existing behavior: chat history panel toggle default, search, dialogs, group actions, and viewport constraints (desktop 1440×900, mobile 390×844, short landscape).
- Final gates: `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e`; GitNexus analyze/detect-changes with no `partial`/`truncated`.

## Review Focus

- **Dead task-detail column:** with no tasks, `/tasks` must not render the "Select a task to inspect it." panel beside the empty list (single column).
- **Heading alignment:** on `/tasks`, the eyebrow, h1, and intro must share the same left x (left-aligned block), like every other page.
- **Skills empty preview:** with no skills, the "Select a skill" empty state must be vertically centered in the 460px preview panel.
- **Container uniformity:** command-center, automation, mcp, setup, tasks, skills, memory, models, settings share the `min(1240px, calc(100% - 36px))` width.
- **Chat welcome:** the welcome block must not be shifted up by a transform hack; it stays vertically centered.

---

### Task 1: Tokens, container widths, top margins, and the tasks heading block

**Files:**
- Modify: `apps/web/src/app/globals.css`
- Modify: `apps/web/src/components/task-center.tsx` (heading wrapper class)
- Test: `tests/e2e/layout-polish.spec.ts`

**Interfaces:**
- Produces token `--shadow-card` (dark and light values).
- Produces `.page-heading` block class: `display: block; margin: 0 0 20px;`.
- Produces unified container rule: content wrappers `width: min(1240px, calc(100% - 36px))` and `margin-top: 34px` where currently 0/40/54/64.

- [ ] **Step 1: Write the failing tests**

In `tests/e2e/layout-polish.spec.ts` add:

```ts
test("app page containers share the unified 1240px width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const route of ["/tasks", "/skills", "/mcp", "/command-center", "/automation", "/setup"]) {
    await page.goto(`http://127.0.0.1:3210${route}`);
    const width = await page.evaluate(() => {
      const first = document.querySelector("main > *");
      return first ? first.getBoundingClientRect().width : 0;
    });
    expect(Math.round(width)).toBe(1404); // min(1240, 1440 - 36)
  }
});
```

Also assert on `/tasks` that the eyebrow x and the h1 x are equal (left-aligned heading block).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: FAIL (container widths differ; tasks heading kids misalign).

- [ ] **Step 3: Implement CSS token and container unification**

In `globals.css`:
- Add `--shadow-card: <value>` to `:root` and to `[data-theme="light"]`.
- Change `.command-content`, `.automation-content`, `.mcp-content`, `.setup-content` widths from `min(1120/1180/780px, ...)` to `min(1240px, calc(100% - 36px))`.
- Change top margins: `.task-content` 0→34px; `.models-content` 0→34px; `.settings-content` 0→34px; `.command-content` 54→34; `.automation-content` 40→34; `.setup-content` 64→34.
- Add `.page-heading { display: block; margin: 0 0 20px; }`.

In `task-center.tsx`, change the tasks heading wrapper from `className="memory-heading"` to `className="page-heading"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: PASS.

---

### Task 2: Remove the dead tasks detail column

**Files:**
- Modify: `apps/web/src/components/task-center.tsx`
- Test: `tests/e2e/layout-polish.spec.ts`

**Interfaces:**
- Produces: the `<section className="task-detail">` renders only when `selectedId` is non-null.

- [ ] **Step 1: Write the failing test**

Add: with `/api/v1/tasks` mocked to `{ tasks: [] }` and `/api/v1/artifacts/retention` mocked to `{ count: 0, bytes: 0 }`, goto `/tasks`; assert `main .task-detail` has count 0.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: FAIL (the empty panel exists).

- [ ] **Step 3: Implement**

Wrap the task-detail section in `{selectedId ? (...) : null}`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: PASS.

---

### Task 3: Center the skills empty preview

**Files:**
- Modify: `apps/web/src/app/globals.css`
- Test: `tests/e2e/layout-polish.spec.ts`

**Interfaces:**
- Produces: `.skills-detail:has(.skills-detail-empty) { display: flex; align-items: center; justify-content: center; }`.

- [ ] **Step 1: Write the failing test**

Mock `/api/v1/skills` to `{ skills: [] }` and `/api/v1/skills/settings` to a settings object; goto `/skills`; assert the `.skills-detail-empty` center y is within 2px of the `.skills-panel.skills-detail` center y.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: FAIL (empty state sits at top).

- [ ] **Step 3: Implement the CSS rule**

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: PASS.

---

### Task 4: Unified card language, micro-label step-ups, chat welcome fix

**Files:**
- Modify: `apps/web/src/app/globals.css`

**Interfaces:**
- Produces: shared card rule `.setup-card, .model-card, .skill-card, .task-detail, .mcp-card, .memory-panel, .command-panel, .health-card { padding: 16px; border-radius: var(--radius-md); box-shadow: var(--shadow-card); }`.
- Produces micro-label font-size step-ups (status pills 10px, ui-badge 10px, skill-badge 9px, model-badge 10px, mcp-badge 9px, automation tag 9px, command-palette group 10px).
- Produces `.welcome` without `transform: translateY(-20px)`.

- [ ] **Step 1: Write the failing tests**

In `tests/e2e/layout-polish.spec.ts`:
- Assert computed `border-radius` of `.setup-card` equals the `--radius-md` value (10px) on `/tasks`.
- Assert computed `font-size` of a status pill is at least 10px on `/tasks` (create a task? simpler: assert `.status-pending` font-size via a tasks page with a task — mock one task).
- Assert `.welcome` has no transform (getComputedStyle transform is none/empty) on `/` with no messages.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: FAIL for radius/padding/font-size/transform as appropriate.

- [ ] **Step 3: Implement the CSS rules**

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test:e2e tests/e2e/layout-polish.spec.ts`
Expected: PASS.

---

### Task 5: Full gates

- [ ] Run `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e`.
- [ ] Run GitNexus `analyze --index-only` and `detect-changes --scope all --repo .`; no `partial`/`truncated`.
- [ ] Commit locally (no push).
