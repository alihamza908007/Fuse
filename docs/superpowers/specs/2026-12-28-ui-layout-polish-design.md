# UI Layout Polish Design

## Goal

Make spacing, layout, and borders consistent across every app page and chat surface, using the existing semantic-token CSS only (no Tailwind, no new dependencies, no raw hex outside token blocks).

## Audit findings (desktop 1440×900, routes `/`, `/tasks`, `/skills`, `/mcp`, `/memory`, `/models`, `/settings`, `/setup`, `/automation`)

1. Page content containers use three different widths: 1120 (command-center, automation), 1180 (mcp), 1240 (tasks, skills, memory, models, settings), 780 (setup).
2. The tasks page heading reuses the `space-between` heading pattern: measured geometry shows the eyebrow at x=118, the h1 centered at x=471, and the intro at x=810, while every other page left-aligns eyebrow/h1/intro.
3. The tasks page, with no tasks, renders a dead two-column split: a 297px "No tasks here yet" box beside a 929px empty "Select a task to inspect it." panel.
4. The skills preview panel keeps `min-height: 460px` while its empty state renders only at the top, leaving a large blank area.
5. Card padding/radius are inconsistent: setup-card 23px/14px, model-card 16px/12px, skill-card 9px/10px, task-card 13px/10px, task-detail 20px/12px, mcp-card 18px/12px, health-card 11px/9px.
6. Micro-labels use 8–9px (status pills, skill/model/mcp/ui badges, automation tag, command-palette group).
7. The chat welcome uses a `translateY(-20px)` hack instead of the flex centering already present.

## Design decisions

1. **One content width**: every app page container becomes `min(1240px, calc(100% - 36px))`.
2. **One heading pattern**: page headings are left-aligned blocks (eyebrow, h1, intro). The tasks page switches from the `memory-heading` flex pattern to a new `.page-heading` block class.
3. **Uniform top spacing**: page content wrappers use `margin: 34px auto 0`; the tasks heading block adds `margin-bottom: 20px`.
4. **No dead task-detail column**: the tasks detail panel renders only when a task is selected; with no tasks the layout is a single column.
5. **Centered skills empty state**: when no skill is selected, the empty state is vertically centered inside the fixed-height preview panel.
6. **Unified card language**: panel/card classes (`.setup-card`, `.model-card`, `.skill-card`, `.task-detail`, `.mcp-card`, `.memory-panel`, `.command-panel`, `.health-card`) share `padding: 16px`, `border-radius: var(--radius-md)`, and a new `--shadow-card` token.
7. **Micro-label step-up**: status pills 9→10px, ui-badge 9→10px, skill-badge 8→9px, model-badge 9→10px, mcp-badge 8→9px, automation tag 8→9px, command-palette group 9→10px.
8. **Chat welcome**: drop the `translateY(-20px)` hack; keep the existing flex centering.

## Global constraints

- No Tailwind, no new dependencies, no raw hex colors outside the token blocks in `apps/web/src/app/globals.css`.
- All colors/spacing/radii come from existing semantic tokens plus the new `--shadow-card` token defined in both `:root` and `[data-theme="light"]`.
- Preserve existing behavior: chat history panel toggle default, search, dialogs, group actions, and viewport constraints (desktop 1440×900, mobile 390×844, short landscape).
- Final gates: `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:eval`, `pnpm build`, `pnpm test:e2e`; GitNexus analyze/detect-changes with no `partial`/`truncated`.
