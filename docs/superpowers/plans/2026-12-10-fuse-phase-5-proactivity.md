# FUSE Phase 5 — Proactivity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add proactivity: schedules, reminders, standing instructions, event rules, heartbeats, deduplicated notifications with quiet hours, and a deterministic decision engine over recorded system events.

**Architecture:** Five tasks in four vertical slices, each ending with a testable increment: (1) proactivity data model + contracts + definition APIs + Automation Center UI; (2) an idempotent cron schedule tick; (3) heartbeat checks with recoverable finding records; (4) notification dedupe/quiet hours/in-app center + opt-in macOS adapter; (5) `SystemEvent` processing lifecycle and the decision engine. The worker owns ticks/heartbeats/engine; the web owns validation, persistence, APIs and UI; new Prisma migrations are added (never edited).

**Tech Stack:** pnpm monorepo, TypeScript strict, Zod, Prisma 6.19, pg-boss 12.41, vitest. Node ≥ 22.12, ESM.

**Spec:** `docs/superpowers/specs/2026-12-10-fuse-phase-5-proactivity-design.md`

## Global Constraints

- Ollama is the only inference provider; native tool-calling only. Phase 5 inference is constrained (heartbeat checks and decision-engine recommendations are deterministic or Zod-validated structured outputs subject to permission checks).
- All external input is Zod-validated; TypeScript strict.
- The worker executes work; the web process only validates, persists, enqueues and streams.
- Database is the source of truth; a job payload is only an identifier.
- Never edit applied Prisma migrations; add new ones. Apply/verify on `fuse_test` before touching `fuse`.
- Never touch Brain-Bash containers. Compose project stays `fuse`.
- Do not log memory contents or secrets.
- Standing instructions remain canonical on disk at `instructions/standing-instructions.md`; DB mirror is derived/updated on change.
- Timezone handling: system-local (my call). Quiet hours: `proactivity.quietHours` in AppSetting, `HH:mm` start/end, system-local, including overnight windows.
- Mutation APIs are origin-protected (reuse `isSameOriginMutation`); audit events for user mutations.

## Review Focus

1. **Duplicate schedule occurrences** — a worker restart or delayed tick must not enqueue the same occurrence twice. Test in Task 2: `tests/integration/memory-proactivity-schedules.test.ts` — "the same occurrence key maps to one row and one enqueue".
2. **One-time vs recurring reminders** — a one-time reminder fires once; a recurring one fires on its schedule; completing/dismissing a one-time reminder prevents the fire. Test in Task 2: "completing a one-time reminder does not enqueue it".
3. **SystemEvent crash recovery** — a worker crash mid-engine must not duplicate task creation or approval requests; the event must reach a terminal state. Test in Task 5: "a claimed-but-unprocessed event is retried and processed exactly once".
4. **Quiet hours** — a notification created during quiet hours is persisted but not delivered until quiet hours end; delivery status per channel. Test in Task 4: "a notification inside quiet hours is stored with delivery suppressed and delivered after quiet hours".
5. **Rule execution safety** — an automation rule that creates a task must run the normal task creation checks (tool capability, approval semantics); `request approval` creates a real auditable approval. Test in Task 5: "a CREATE_TASK rule on a task that lacks native tool capability creates nothing".

---

## Task 1: Proactivity data model, contracts, and definition APIs

**Files:**
- Create: `packages/database/prisma/migrations/20261210120000_proactivity/migration.sql`
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/contracts/src/proactivity.ts`
- Create: `packages/contracts/src/cron.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `apps/web/src/app/api/v1/proactivity/schedules/route.ts` (GET, PUT)
- Create: `apps/web/src/app/api/v1/proactivity/reminders/route.ts` (GET, PUT, POST)
- Create: `apps/web/src/app/api/v1/proactivity/standing-instructions/route.ts` (GET, PUT)
- Create: `apps/web/src/app/api/v1/proactivity/system-events/route.ts` (GET)
- Create: `apps/web/src/app/api/v1/proactivity/notifications/route.ts` (GET)
- Create: `apps/web/src/app/api/v1/proactivity/rules/route.ts` (GET, PUT)
- Create: `apps/web/src/app/automation/page.tsx`
- Create: `apps/web/src/components/automation-center.tsx`
- Create: `packages/memory/src/standing-instructions.ts`
- Test: `tests/integration/memory-proactivity-definitions.test.ts`

**Interfaces:**
- Consumes: existing patterns from `packages/contracts/src/dream.ts`, `apps/web/src/app/api/v1/memory/dream/route.ts`, `packages/memory/src/schedule.ts`, `packages/memory/src/files.ts`.
- Produces:
  - Zod schemas in `packages/contracts/src/proactivity.ts`:
    - `ProactivityScheduleSchema`: `{ id: string, name: string, cron: string, enabled: boolean, payload?: unknown }`
    - `ProactivityReminderSchema`: `{ id: string, kind: "ONE_TIME" | "RECURRING", dueAt?: Date, recurrence?: unknown, source?: { type: "TASK" | "MESSAGE", id: string }, status: "ACTIVE" | "COMPLETED" | "DISMISSED" }`
    - `SystemEventSchema`: `{ id: string, sourceType: "TASK" | "MESSAGE" | "AGENT_RUN" | "APP", sourceId: string, kind: string, status: "PENDING" | "PROCESSING" | "PROCESSED" | "FAILED", matchedRuleId?: string, action?: string, result?: unknown }`
    - `ProactivityNotificationSchema`: `{ id: string, dedupeKey: string, severity: "INFO" | "WARNING" | "ERROR", title: string, message: string, read: boolean }`
    - `AutomationRuleSchema`: `{ id: string, name: string, match?: unknown, action: "IGNORE" | "STORE" | "CREATE_TASK" | "RECOMMEND" | "NOTIFY" | "REQUEST_APPROVAL", params?: unknown, priority: number, enabled: boolean }`
  - `parseCron(expr: string): { minute: number[]; hour: number[]; dom?: number[]; month?: number[]; dow?: number[] } | null` in `packages/contracts/src/cron.ts`.

Prisma models to add to `packages/database/prisma/schema.prisma`:
- `ProactivitySchedule` (id, name, cron, enabled, payload?)
- `ProactivityReminder` (id, kind, dueAt?, recurrence?, source TaskId?/MessageId?, status)
- `ProactivityScheduleOccurrence` (id, scheduleId, occurrenceKey @unique, status "PENDING" | "ENQUEUED", createdAt)
- `SystemEvent` (id, sourceType, sourceId, kind, status, matchedRuleId?, action?, result?, idempotencyKey?)
- `ProactivityNotification` (id, dedupeKey @unique, severity, title, message, read)
- `ProactivityFinding` (id, condition, sourceType, sourceId, message, state "OPEN" | "RESOLVED", createdAt, resolvedAt?)
- `AutomationRule` (id, name, match?, action, params?, priority, enabled)
- `ProactivityStoredIntent` (id, ruleId, sourceId, kind, payload)

### Task 1 steps

- [ ] **Step 1: Write the failing test** `tests/integration/memory-proactivity-definitions.test.ts` covering: schedule CRUD round-trip via the route handlers (GET list, PUT create/update, cross-origin PUT rejected), reminder creation (ONE_TIME with dueAt, RECURRING, completion sets COMPLETED and prevents refire), standing-instruction GET/PUT (PUT writes the canonical file and mirrors into DB), system-event list returns rows, notification list returns rows, rule list returns rows, contract schema rejects malformed payloads (e.g. invalid cron, missing id).
- [ ] **Step 2: Run test to verify it fails** (`set -a; . ./.env; set +a; export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"; pnpm test:integration tests/integration/memory-proactivity-definitions.test.ts`)
- [ ] **Step 3: Add the Prisma models** listed above (with indexes for lookup: scheduleId, sourceId, dedupeKey, idempotencyKey, rule priority).
- [ ] **Step 4: Add migration** `packages/database/prisma/migrations/20261210120000_proactivity/migration.sql` (enum + tables + indexes). Never edit applied migrations.
- [ ] **Step 5: Add the Zod schemas** in `packages/contracts/src/proactivity.ts`, export from `packages/contracts/src/index.ts`; add `parseCron` in `packages/contracts/src/cron.ts`.
- [ ] **Step 6: Add the API route files** under `apps/web/src/app/api/v1/proactivity/*` following the existing route pattern (runtime nodejs, dynamic force-dynamic, origin check on mutations, audit event on writes, `Response.json`).
- [ ] **Step 7: Add `packages/memory/src/standing-instructions.ts`** with `readStandingInstructions(root)`, `writeStandingInstructions(root, content)`, `mirrorStandingInstructions(root)` (writes DB mirror rows from the canonical file).
- [ ] **Step 8: Add the Automation Center UI** `apps/web/src/app/automation/page.tsx` + `apps/web/src/components/automation-center.tsx` (lists schedules, reminders, standing instructions, notifications, rules; compact summary also on Command Center per design).
- [ ] **Step 9: Run the test to verify it passes**; then `pnpm typecheck`, `pnpm test`, `pnpm test:integration` (integration: the new file plus regression).

## Task 2: Idempotent schedule tick and reminder semantics

**Files:**
- Create: `apps/worker/src/proactivity-scheduler.ts`
- Modify: `apps/worker/src/index.ts` (wire the schedule tick interval, e.g. every 60s)
- Test: `tests/integration/memory-proactivity-schedules.test.ts`

**Interfaces:**
- Consumes: Task 1 Zod schemas, `db` from `@fuse/database`, `parseCron` from `@fuse/contracts`, pg-boss `send` with `singletonKey`.
- Produces:
  - `enqueueDueProactivityOccurrences(boss: PgBoss): Promise<{ schedules: number; reminders: number }>` in `apps/worker/src/proactivity-scheduler.ts`.
  - A one-time reminder with `dueAt <= now` and status `ACTIVE` is enqueued once; completing/dismissing it (via API in Task 1) sets status and prevents enqueue.

### Task 2 steps

- [ ] **Step 1: Write the failing test** covering: two ticks with the same due instant produce one occurrence row and one enqueue; a worker restart with a pending occurrence (status PENDING) recovers and enqueues it exactly once; a one-time reminder with dueAt in the past is enqueued once; completing/dismissing a one-time reminder prevents enqueue.
- [ ] **Step 2: Run test to verify it fails**.
- [ ] **Step 3: Implement `apps/worker/src/proactivity-scheduler.ts`**: compute due cron occurrences for enabled schedules (system-local), dedupe by `occurrenceKey = \`${scheduleId}:${utcInstantISO}\`` (unique constraint on the column), upsert occurrence row (status PENDING) then enqueue via pg-boss with job payload containing only identifiers; singleton key prevents duplicate sends.
- [ ] **Step 4: Run test to verify it passes**; wire into `apps/worker/src/index.ts` maintain loop; run typecheck + full unit/integration.

## Task 3: Heartbeat checks

**Files:**
- Create: `apps/worker/src/heartbeat-checks.ts`
- Modify: `apps/worker/src/index.ts` (heartbeat tick)
- Test: `tests/integration/memory-proactivity-heartbeat.test.ts`

**Interfaces:**
- Consumes: Task 1 models; db queries for failed tasks (`Task.status = "FAILED"`), pending non-expired approvals, reminders due, SystemEvents with status PENDING/PROCESSING/FAILED, standing instructions.
- Produces: `runProactivityHeartbeat(): Promise<{ findings: number; resolved: number }>` in `apps/worker/src/heartbeat-checks.ts`; findings are persisted as `ProactivityFinding` rows (deduped by condition+source).

### Task 3 steps

- [ ] **Step 1: Write the failing test** covering: a task with status FAILED and no open finding produces one finding (OPEN); a due reminder with no open finding produces one; an approval PENDING and not expired produces one; an expired approval produces none (Phase 3 recovery handles it); a SystemEvent in PENDING/PROCESSING status is reported as unprocessed/open, while PROCESSED/FAILED ones are not; a completed one-time reminder is not re-reported; findings are deduplicated across repeated heartbeat runs (same condition+source maps to one row).
- [ ] **Step 2: Run test to verify it fails**.
- [ ] **Step 3: Implement `apps/worker/src/heartbeat-checks.ts`** with cheap DB checks first, no inference.
- [ ] **Step 4: Run test to verify it passes**; wire into worker index; typecheck + suites.

## Task 4: Notifications (dedupe, quiet hours, in-app center, macOS adapter)

**Files:**
- Create: `apps/worker/src/notification-delivery.ts`
- Create: `apps/worker/src/mac-osa-adapter.ts` (opt-in, disabled until enabled in Settings; uses child_process execFile with argument arrays)
- Modify: `packages/memory/src/schedule.ts` (add quiet hours get/set via AppSetting key `proactivity.quietHours`; schema: `{ enabled: boolean, start: string, end: string }` with HH:mm, overnight support)
- Modify: `apps/web/src/app/api/v1/proactivity/notifications/route.ts` (extend: GET returns notifications; PUT marks read; responses include delivery status)
- Test: `tests/integration/memory-proactivity-notifications.test.ts`

**Interfaces:**
- Consumes: Task 1 `ProactivityNotificationSchema`; `getProactivityQuietHours` / `setProactivityQuietHours` from `packages/memory/src/schedule.ts`.
- Produces:
  - `createNotification(input: { dedupeKey: string; severity: "INFO" | "WARNING" | "ERROR"; title: string; message: string }): Promise<ProactivityNotification>` — dedupes on `dedupeKey` (unique constraint); delivery job (or immediate in-worker pass) records per-channel delivery status; quiet hours suppress delivery only.

### Task 4 steps

- [ ] **Step 1: Write the failing test** covering: creating two notifications with the same dedupeKey yields one row; a notification whose quiet window is active is stored but not delivered until quiet hours end; macOS adapter is a no-op unless enabled in Settings (assert `isMacOsAdapterEnabled()` false by default); delivery status per channel recorded (in-app delivered true, macos not attempted).
- [ ] **Step 2: Run test to verify it fails**.
- [ ] **Step 3: Implement quiet hours get/set + dedupe upsert + delivery separation** in `packages/memory/src/schedule.ts` (or a new `packages/memory/src/notifications.ts`).
- [ ] **Step 4: Run test to verify it passes**; typecheck + suites.

## Task 5: SystemEvent lifecycle and decision engine

**Files:**
- Create: `apps/worker/src/event-engine.ts`
- Modify: `apps/worker/src/index.ts` (engine tick / claim processing)
- Test: `tests/integration/memory-proactivity-events.test.ts`

**Interfaces:**
- Consumes: Task 1 `SystemEventSchema`, `AutomationRuleSchema`, `createTask`/`createApproval` paths from tasks package.
- Produces:
  - `processSystemEvents(): Promise<{ processed: number; failed: number }>` in `apps/worker/src/event-engine.ts`.
  - Actions: `IGNORE`, `STORE`, `CREATE_TASK`, `RECOMMEND`, `NOTIFY`, `REQUEST_APPROVAL`. `STORE` persists a `ProactivityStoredIntent` row; `RECOMMEND` and `NOTIFY` create notifications with dedupeKey `${eventId}:recommend` / `${eventId}:notify`; `CREATE_TASK` calls the existing task creation service; `REQUEST_APPROVAL` creates a real auditable `Approval`.

### Task 5 steps

- [ ] **Step 1: Write the failing test** covering: an event with no matching rule → status PROCESED, action null; a rule with action IGNORE → no side effects; a rule with action NOTIFY → exactly one notification with dedupeKey `${eventId}:notify`; a second run of the same event does not re-execute (idempotent).
- [ ] **Step 2: Run test to verify it fails**.
- [ ] **Step 3: Implement `apps/worker/src/event-engine.ts`** with atomic claiming (status PROCESSING) and rule matching (first enabled match by priority), persisting outcome (matchedRuleId, action, result, status PROCESSED|FAILED, processedAt).
- [ ] **Step 4: Run test to verify it passes**; wire engine tick into worker index; typecheck + suites.
