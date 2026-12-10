# FUSE Phase 5 — Proactivity Design

**Status:** Approved with refinements (2026-12-10)
**Date:** 2026-12-10
**Owner:** Bob
**Related:** [`2026-12-07-fuse-design.md`](./2026-12-07-fuse-design.md) §13 (Proactivity), §19; [`2026-12-09-fuse-phase-4-dreaming.md`](../plans/2026-12-09-fuse-phase-4-dreaming.md)

---

## 1. Intent and why

Phase 4 made dreaming durable and inspectable. Phase 5 makes the system **proactive** in the same spirit: the user should be able to define schedules, reminders, standing instructions and event rules, have the worker check for due work on a heartbeat, deduplicate notifications, respect quiet hours, and let an automation rule or decision engine turn recorded events into actions (ignore, store, create task, recommend, notify or request approval).

Success looks like: the Automation Center lists schedules, reminders, standing instructions and rules; a schedule fires on its cron + timezone; a heartbeat notices a due reminder, a failed task, a pending approval, a stale project or an unprocessed event; notifications repeat only once per condition; quiet hours suppress delivery but keep the record; an event (e.g. a task reaching FAILED) is recorded as a `SystemEvent` and can be routed by a rule to "create task" or "request approval".

## 2. What exists today

- pnpm monorepo: `apps/web` (Next.js App Router), `apps/worker` (tsx), packages `agent`, `config`, `contracts`, `database`, `memory`, `observability`, `ollama`.
- PostgreSQL 17 + pgvector in Docker Compose project `fuse`; all 10 Prisma migrations applied to `fuse` and `fuse_test` (Phase 4 done).
- pg-boss queues: `agent-run`, `task-execute`, `memory-dream` (+ `-dlq` variants); worker composition root with claim/retry/DLQ handling.
- Worker heartbeat loop updating `WorkerHeartbeat` rows (already present).
- `AppSetting` (key/value JSON) used for the Phase 4 dream schedule; origin-protected API routes and Zod contract patterns already established; audit events recorded for user actions.
- Standing instructions already seeded as a canonical file `instructions/standing-instructions.md` and read by the agent context; not yet editable via UI or mirrored into the database for retrieval.
- Not built yet: `Schedule`, `Reminder`, `SystemEvent`, `Notification` models; cron scheduling; heartbeat checks; notification dedupe/quiet hours; decision engine; Automation Center.

## 3. Goals

1. Store user-defined schedules (cron + timezone), reminders, standing instructions and event rules, with full CRUD APIs and UI.
2. A schedule tick enqueues due work (cron semantics with timezone support), idempotently: each occurrence is keyed by `scheduleId` + the occurrence's UTC instant and recorded exactly once (unique at the database level), with recovery of pending occurrences after worker restarts.
3. The worker heartbeat periodically checks due reminders, failed tasks, pending approvals, stale projects, unprocessed events and standing instructions.
4. Notifications are deduplicated by stable keys, carry severity, respect quiet hours, are recorded in-app, and can additionally deliver through an opt-in macOS adapter (disabled until enabled in Settings). Creation is separated from delivery: each notification is persisted once with per-channel delivery status.
5. `SystemEvent` records task changes, message events, completed runs and local application events, with an explicit processing lifecycle (PENDING → PROCESSING → PROCESSED | FAILED) and persisted outcome (matched rule, selected action, execution result, timestamps).
6. An automation rule or decision engine maps a `SystemEvent` to an action: ignore, store, create task, recommend, notify or request approval.
7. Standing instructions stay canonical on disk (`instructions/standing-instructions.md`) and are mirrored into the database for retrieval; they are editable in the UI without breaking the file.

## 4. Non-goals

- Outbound web access, browser/fetch/web-search tools, topic monitoring and external services (spec: Phase 5 has no outbound web access).
- Multi-user accounts, cloud sync, MCP tools (Phase 6).
- Dreaming/consolidation changes (Phase 4, done).
- A visual workflow editor or user-authored step graphs.
- Full Settings polish, light theme, command palette (Phase 7).

## 5. Anti-goals

- A task that reports `COMPLETED` without a persisted result and step trail.
- Silent filesystem writes; standing-instruction edits must update the canonical file and mirror it.
- Duplicate notifications for the same condition.
- Quiet hours suppressing storage — quiet hours suppress delivery only; the in-app record always exists.
- Hiding failures: heartbeat findings must be specific and inspectable.

## 6. Constraints and decisions already made

- pnpm monorepo; PostgreSQL 17 + pgvector in Docker project `fuse`; Prisma 6.19 owns the schema; new migrations only (never edit applied ones); apply/verify on `fuse_test` before touching `fuse`.
- Ollama is the only inference provider; native tool-calling only; Zod validation on all external input; TypeScript strict.
- The worker executes work; the web process validates, persists, enqueues and streams.
- Never touch Brain-Bash containers.
- Cron parsing: small internal 5-field parser (standard syntax subset); no new dependency.
- Database is the source of truth; a job payload is only an identifier.
- The decision engine is deterministic in Phase 5: rules match structured events and select explicitly configured actions. If an event genuinely needs interpretation, an LLM can produce a structured recommendation, validated through Zod and subject to the same permission and approval controls.
- Automation rules must respect the existing task creation and permission model; request approval creates a real, auditable approval; expired approvals follow the Phase 3 recovery behavior.

## 7. Approach

### 7.1 Options considered

**A. Vertical slices (chosen).** Four slices, each ending with a testable increment:
- **Slice 5.1 — Proactivity definitions.**
- **Slice 5.2 — Heartbeat.**
- **Slice 5.3 — Notifications.**
- **Slice 5.4 — Decision engine.**

**B. Minimal first slice (rejected).** Only schedules/reminders with dedupe; leaves heartbeats, notifications, decision engine unimplemented.

**C. Everything at once (rejected).** Too large for a verified increment; against the repo's vertical-slice pattern.

### 7.2 Decision

Vertical slices (A).

### 7.3 Slice breakdown (details for the plan)

- **5.1:**
  - Models: `Schedule` (name, cron, timezone, enabled, payload), `Reminder` (one-time with a due timestamp, or recurring with recurrence rules + timezone, or linked to a task/message source), `StandingInstruction` (mirror of the canonical file), `SystemEvent` (storage only at this stage), `Notification` (storage only at this stage).
  - Standing instructions: canonical file is the source of truth; UI edit writes the file and mirrors into the DB for retrieval.
  - APIs: `GET/PUT /api/v1/proactivity/schedules`, `/reminders`, `/standing-instructions`; Automation Center on a dedicated `/automation` page (compact summary on the Command Center).
  - Schedule tick: computes due occurrences in the schedule's timezone; each occurrence keyed by `scheduleId` + UTC instant; recorded once (unique constraint), then enqueued with a job payload containing only identifiers; pending occurrences are recovered after worker restarts; DST/timezone changes are handled by computing occurrences in the schedule's timezone and keying by UTC instant.
  - Reminder completion/dismissal prevents the reminder from firing again.
- **5.2:**
  - Heartbeat job in the worker (reusing the existing heartbeat cadence).
  - Checks, cheap first, in this order: due reminders (cron now), tasks with status `FAILED`, approvals with status `PENDING` and not expired, stale projects, unprocessed events (SystemEvents not yet `PROCESSED`), standing instructions needing review.
  - "Stale project": a project is stale only if it is explicitly tracked (active/inactive state exists) and has no meaningful activity (task execution, agent runs, or explicit project activity timestamps) for 24 hours.
  - Each check produces an identifiable finding (source, condition, timestamp, resolution state); repeated heartbeat runs update or deduplicate existing findings; failed checks are retried independently; expired approvals are failed per the Phase 3 recovery behavior instead of staying pending.
- **5.3:**
  - `Notification` rows are persisted once (unique dedupe key), with severity and read state.
  - Delivery is separate: per-channel delivery status; quiet hours (config: `proactivity.quietHours` — HH:mm start/end, system-local, including overnight windows) suppress delivery only; eligible notifications are delivered after quiet hours end.
  - In-app notification center API (`GET /notifications`, mark-read); macOS adapter opt-in and disabled until enabled in Settings; uses a controlled process invocation with argument arrays (never shell interpolation of notification content); every notification is recorded in-app regardless of channel delivery.
- **5.4:**
  - Rule model (event match: sourceType/sourceId or kind; action; params) + deterministic decision engine.
  - Actions: `ignore`, `store`, `create task`, `recommend`, `notify`, `request approval`.
  - `SystemEvent` lifecycle: `PENDING → PROCESSING → PROCESSED | FAILED`; outcome persists matched rule, selected action, execution result and timestamps; atomic claiming and idempotency keys so a worker crash cannot cause duplicate task creation, approvals or notifications.
  - `create task` reuses the existing task creation path (natural-language instruction, conversation link, tool-capability checks); `request approval` creates a real, auditable `Approval`; expired approvals follow Phase 3 recovery.

## 8. Decisions (my calls)

- Timezone handling: system-local (consistent with the rest of the app; per-user timezone setting is deferred to a later phase).
- Notifications: in-app center first; macOS adapter opt-in and disabled until enabled in Settings (spec-mandated); every notification is recorded in-app regardless of channel delivery.
- Dedupe: stable key derived from (condition type, target, time bucket); no repeated alerts for the same condition within the bucket.
- Quiet hours: `proactivity.quietHours` in AppSetting — HH:mm start/end, system-local, including overnight windows; suppresses delivery only, records remain.
- Standing instructions: canonical file is the source of truth; the DB mirror is derived/updated on change; UI edit writes the file and mirrors.
- Schedule/reminder time matching: system-local cron semantics; stored timestamps in UTC; occurrences keyed by UTC instant.
- Heartbeat cadence: reuse the existing worker heartbeat interval; checks run in the worker process; cheap database checks first; inference only when a trigger requires reasoning.

## 9. Open items for the user

- Confirm the Automation Center page layout (dedicated `/automation` page with compact summary on the Command Center).
- Confirm quiet-hours edge cases (overnight windows) and the stale-project threshold (24 hours).
