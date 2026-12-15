# Phase 5 — Proactivity Report

**Verified:** 2026-12-11
**Implementation status:** Phase 5 proactivity scope is implemented, reviewed and verified against the isolated `fuse_test` database; the Phase 5 migrations are also applied to the development `fuse` database (verified 2026-12-11 with `prisma migrate deploy` and `prisma migrate status`).

## Delivered

- Database: `ProactivitySchedule`, `ProactivityReminder`, `ProactivityScheduleOccurrence` (unique `occurrenceKey`), `SystemEvent` (unique `idempotencyKey`, claim token `claimedAt`), `ProactivityNotification` (unique `dedupeKey`), `ProactivityFinding` (unique `condition + sourceType + sourceId`), `AutomationRule` and `ProactivityStoredIntent`, plus their enums and the `StandingInstruction` mirror. Additive migrations `20261210120000_proactivity`, `20261211000000_proactivity_standing_instruction`, `20261211120000_proactivity_review_fixes` and `20261211140000_proactivity_reminder_content` — applied to `fuse_test` and `fuse`; no applied migration was edited.
- Contracts (`@fuse/contracts`): strict Zod schemas for schedules, reminders, system events, notifications, findings and automation rules; `ProactivityJobSchema` (`scheduleId`/`reminderId` + `occurrenceKey`); and `parseCron` with wildcards, lists, ranges (`1-5`), steps (`*/5`, `1-5/2`) and the Sunday `7` alias.
- Scheduler (`@fuse/worker`): per-minute tick over a minute-floored grid with an open `(now-24h, now]` window and per-entity `createdAt` clamp. Occurrence keys are `scheduleId:<utcMinute>` / `reminder:<id>:<utcMinute>`, so overlapping ticks, restarts and delayed passes enqueue each cron minute once. Catch-up is single-shot (the latest missed minute), preventing a laptop wake or re-enabled schedule from replaying history into rule actions. One-time reminders fire once and complete on record; recurring reminders require and persist a cron recurrence. Pending occurrences are recovered once and skipped when their schedule is disabled or their reminder is dismissed/inactive.
- Queue: `proactivity` and `proactivity-dlq` queues with real consumers. Jobs carry only identifiers plus the stable `occurrenceKey`; re-delivery becomes an idempotent `SystemEvent` (`occurrence:<key>`) and, for reminders, a deduplicated notification. DLQ delivery marks the occurrence `FAILED`.
- Heartbeats: `runProactivityHeartbeat` records specific, inspectable findings for failed tasks, due one-time reminders, pending non-expired approvals and unprocessed system events; findings upsert on a compound unique key, reopen when a condition returns, and resolve with `resolvedAt` when it clears. Exposed read-only at `GET /api/v1/proactivity/findings`.
- Notifications: unique `dedupeKey` prevents duplicates; severity is validated; delivery status is per channel in the existing `delivered` JSON (`{inApp, macos}`). Quiet hours are system-local, overnight-safe, range-validated `HH:mm`, with `start === end` meaning an empty window; suppressed rows persist and are delivered once the window clears. Native macOS delivery is opt-in via `FUSE_MACOS_NOTIFICATIONS=1`, checked same-origin-free, and recorded true only after the adapter resolves; AppleScript arguments are escaped and passed through `execFile` (no shell).
- Decision engine: `processSystemEvents` walks `PENDING`/stale `PROCESSING` events with an exclusive `claimedAt` CAS (PENDING claim and stale reclaim), applies the highest-priority enabled rule (`IGNORE`, `STORE`, `CREATE_TASK`, `RECOMMEND`, `NOTIFY`, `REQUEST_APPROVAL`), reuses an approval already requested for the same event, gives approvals a 24h expiry, and always reaches a terminal `PROCESSED`/`FAILED` state. `CREATE_TASK` goes through the normal task service so capability and approval rules apply.
- Event producers: terminal task statuses emit `task_completed`/`task_failed`/`task_cancelled` keyed `task:<id>:<status>`, and a reconciler re-emits any missing terminal event for tasks updated in the last 24h, covering the DLQ, cancellation, approval-expiry and status-write crash paths. `MESSAGE`/`AGENT_RUN` producers are explicitly descoped for Phase 5.
- Standing instructions: canonical file at `instructions/standing-instructions.md`, mirrored into the DB on change, readable and writable through an origin-protected API and editable in the Automation Center.
- Web: origin-protected and audited definition APIs under `/api/v1/proactivity/*` (schedules, reminders, rules, standing instructions, notifications, quiet hours), a Command Center summary, and the Automation Center listing schedules, reminders, standing instructions, open findings, system events, notifications and rules with quiet-hours and standing-instruction editors.

## Verification results

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed across all workspace projects |
| `pnpm test` | Passed: 26 files, 115 tests |
| `pnpm test:integration` | Passed against isolated `fuse_test`: 20 files, 152 tests |
| `pnpm build` (web) | Passed; includes the proactivity definition, findings and quiet-hours routes |
| Migrations | `prisma migrate status` clean and drift-free on `fuse_test` and `fuse` |
| Independent review | Two whole-branch review rounds; Critical, Important and selected Minor findings fixed (see follow-ups) |

## Safeguards in force

- Idempotency is layered: minute-floored occurrence keys backed by a DB unique constraint, pg-boss `singletonKey`, and a consumer that keys events and notifications off the occurrence key.
- Exclusive engine claiming: `claimedAt` CAS prevents two passes from acting on the same event; stale claims are reclaimed only after five minutes.
- Single-shot catch-up: missed schedule minutes collapse to one catch-up occurrence, so rule side effects cannot fan out across a backlog.
- No silent re-fire: completing a one-time reminder marks it `COMPLETED` even if the first enqueue failed; the recorded occurrence is retried once and a completed reminder cannot be reactivated.
- Quiet hours are evaluated in system-local wall-clock time and never drop a notification — delivery resumes when the window ends.
- Approval safety: engine-requested approvals expire after 24h and are reused per event instead of duplicated.
- Inspectability: heartbeat findings are specific records with a read API and UI, satisfying the spec's anti-goal against hiding failures.
- MACOS opt-in is environment-gated and off by default; no secrets or memory contents are logged.

## Limitations

- `MESSAGE` and `AGENT_RUN` system-event producers are not implemented; only terminal task statuses, schedules and reminders feed the engine.
- The heartbeat does not include stale-project or standing-instruction-review checks because the schema has no `Project` model and the plan dropped those checks; both are recorded as follow-ups.
- Occurrence rows are not pruned, and the engine has no retry/quarantine for transient action failures (a failed action is terminal for that event).
- The AppleScript adapter is exercised by inspection and unit-style injection only; real macOS delivery is not covered by CI.
- Timezone handling is system-local by design (spec §8); there is no per-schedule timezone.
- The worker imports the web task service for `CREATE_TASK`; moving `createTask` into `@fuse/tasks` remains a follow-up.

## Exact commands run

```bash
pnpm typecheck
pnpm test
pnpm test:integration        # with DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"
pnpm build
pnpm --filter @fuse/database generate
# prisma migrate deploy / migrate status against fuse_test and fuse
```

## Phase 5 review follow-up (2026-12-11)

The whole-branch review returned not merge-ready (3 Critical, 9 Important); a fix pass resolved all of them:

- **C1** — occurrence keys embedded tick seconds: replaced with a minute-floored grid, stable keys, an open `(now-24h, now]` window, and a 61-second-apart regression test.
- **C2** — no queue consumer/producer: added `proactivity`/DLQ consumers, the `occurrenceKey` job schema, idempotent event/notification emission and terminal task events.
- **C3** — Automation Center crashed on the standing-instructions shape: it now consumes `{content}` and also gained a quiet-hours editor and API.
- **I1–I4** — UTC quiet hours, unvalidated cron, DOM/DOW AND and 24h backfill: system-local quiet hours, range/step cron parsing with route validation, standard OR semantics, and `createdAt`-clamped catch-up.
- **I5–I9** — rules dropping `match`/`params`, non-exclusive stale reclaim, false macOS delivery status, unresolved findings/non-expiring approvals, reminders stuck `ACTIVE`: rules persist filters; `claimedAt` CAS; truthful channel status with escaping; finding unique/resolve; 24h approval expiry; reminder completion independent of send success.

A second review found no Critical issues and 7 Important ones; a second fix pass closed them:

- One-time reminders enqueue only on a newly recorded occurrence and reconcile a recorded-but-active reminder without re-enqueueing; completed reminders cannot be reactivated.
- Schedule/reminder catch-up is single-shot and pending occurrences are skipped when their schedule or reminder is no longer eligible.
- `reconcileTaskStatusEvents` re-emits missed terminal task events for recently updated tasks (DLQ, cancellation, approval expiry, crash window); `MESSAGE`/`AGENT_RUN` producers are explicitly descoped.
- `GET /api/v1/proactivity/findings` plus an Open findings section in the Automation Center expose heartbeat findings.
- Reminders carry `title`/`message` end to end (migration `20261211140000_proactivity_reminder_content`), and standing instructions are editable in the Automation Center.
- Smaller hardening: per-step maintenance isolation, window-bounded occurrence key queries, cron parsed once per entity, `DOW 7` alias, `RECURRING` `dueAt` ignored, reminder transition guard, notification delivery filtered to undelivered rows in `createdAt` order, completed database type exports and a scheduler `singletonKey` assertion.
