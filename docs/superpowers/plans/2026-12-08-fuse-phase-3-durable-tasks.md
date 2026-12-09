# FUSE Phase 3 — Durable Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Complete — 2026-12-09 (Phase 3 durable tasks delivered through Task 18; live smoke verified and smoke data cleaned up).

**Goal:** Make task work durable: create tasks from chat or the Task Center, execute them as checkpointed steps in the worker via pg-boss, recover after crashes, support pause/resume/cancel/retry, and write approved, checksummed artifacts inside a task sandbox.

**Architecture:** pg-boss is the delivery layer for `task-execute` and `agent-run`; `public` tables remain the source of truth. A task is planned into sequential steps; each step is one `runAgentTurn`, fenced by `claimGeneration` and checkpointed. Artifacts are written through `@fuse/artifacts` under `FUSE_WORKSPACE_DIR/<taskId>/` behind a 24-hour approval grant.

**Tech Stack:** TypeScript strict, pnpm workspace, Next.js App Router, Prisma 6.19 / PostgreSQL 17, pg-boss 12.41.0, Ollama, Zod, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-fuse-phase-3-durable-tasks-design.md`

## Global Constraints

- pnpm monorepo; `apps/web` (Next.js), `apps/worker` (tsx), packages under `packages/*`.
- TypeScript strict; every external input validated with Zod.
- Ollama is the only inference provider; native tool calling only.
- PostgreSQL 17 + pgvector in Docker Compose project `fuse`; never touch Brain-Bash containers.
- `fuse` is the development DB; `fuse_test` is the isolated test DB.
- Memory files under `~/Desktop/Fuse-Memory/` are canonical; tasks are memory-neutral (no proposals, no summaries).
- Worker executes work; web validates, persists, enqueues and streams.
- pg-boss `12.41.0`; Node `^22.12.0 || ^24 || >=26`; queue schema `pgboss` is owned by pg-boss, `public` by Prisma.
- Queue names: `agent-run`, `task-execute`, `agent-run-dlq`, `task-execute-dlq`.
- Fencing: every claim increments `claimGeneration`; a stale generation writes nothing.
- Approval TTL `FUSE_APPROVAL_TTL_HOURS=24`; artifact retention `FUSE_ARTIFACT_RETENTION_DAYS=30`.
- Artifacts only under `FUSE_WORKSPACE_DIR/<taskId>/`; max 1 MiB; no absolute paths, `..`, NUL, or symlink escapes.
- Do not edit applied migrations; add new ones.
- Commit after each task; keep `main` green.

## Review Focus

1. **A worker that lost its claim.** It must not write status, steps, logs, checkpoints, audit events or artifact records. Fencing must win even if `job.signal` arrives late.
2. **A crash after an artifact write but before the checkpoint/record.** Re-running the step must produce identical bytes, no duplicate artifact row and no corruption.
3. **Retry after approval expiry.** The expired grant must never be reused; a fresh approval must be requested and the task must pause again.
4. **A non-tool-capable PRIMARY.** Task creation must fail with a clear `422`, not run prose and report success.
5. **Malicious artifact paths.** Absolute paths, `..`, NUL, symlink escape and oversized content must be rejected before any write.

---

## Task 1: Schema, migration and configuration

**Files:**
- Modify: `packages/database/prisma/schema.prisma`
- Create: `packages/database/prisma/migrations/20261208..._durable_tasks/migration.sql` (generated)
- Modify: `packages/config/src/env.ts`, `packages/config/src/config.test.ts`
- Modify: `.env.example`, `scripts/init-env.ts`

**Interfaces:**
- Produces: Prisma enums `TaskStatus`, `TaskStepStatus`, `ApprovalKind`, `ApprovalStatus`; models `Task`, `TaskStep`, `TaskCheckpoint`, `TaskLog`, `ConversationTaskLink`, `Artifact`, `Approval`, `ToolExecution`; `AgentRun.claimGeneration`, `Task.claimGeneration`; env fields `FUSE_ARTIFACT_RETENTION_DAYS`, `FUSE_APPROVAL_TTL_HOURS`.

- [ ] **Step 1: Write the failing env test**

Add to `packages/config/src/config.test.ts`:

```ts
it("defaults artifact retention to 30 days and approval TTL to 24 hours", () => {
  const env = loadEnv({ DATABASE_URL: "postgresql://fuse:secret@127.0.0.1:55432/fuse" });
  expect(env.FUSE_ARTIFACT_RETENTION_DAYS).toBe(30);
  expect(env.FUSE_APPROVAL_TTL_HOURS).toBe(24);
});

it("rejects negative retention and zero TTL", () => {
  expect(() => loadEnv({ DATABASE_URL: "x", FUSE_ARTIFACT_RETENTION_DAYS: "-1" })).toThrow(/FUSE_ARTIFACT_RETENTION_DAYS/);
  expect(() => loadEnv({ DATABASE_URL: "x", FUSE_APPROVAL_TTL_HOURS: "0" })).toThrow(/FUSE_APPROVAL_TTL_HOURS/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @fuse/config test`
Expected: FAIL because the env fields are undefined / not validated.

- [ ] **Step 3: Add the env fields and the Prisma model**

In `EnvSchema`, add after `FUSE_MAX_AGENT_STEPS`:

```ts
FUSE_ARTIFACT_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(30),
FUSE_APPROVAL_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
```

Add the same keys with defaults to `.env.example` and `scripts/init-env.ts`.

In `schema.prisma`, add the enums and models exactly per the spec §8. Required relations:

- `Conversation.tasks Task[]`, `Conversation.taskLinks ConversationTaskLink[]`
- `Message.tasks Task[]` (relation for `Task.sourceMessage`)
- `Task` relations: `conversation?`, `sourceMessage?`, `steps[]`, `checkpoints[]`, `logs[]`, `artifacts[]`, `approvals[]`, `toolExecutions[]`, `conversationLinks[]`
- `Approval` self-relation `renewedFrom Approval? @relation("ApprovalRenewal", ...)` / `renewals Approval[]`
- `AgentRun.claimGeneration Int @default(0)`, `AgentRun.pgBossJobId String?`

Use `onDelete: Cascade` for child rows and `SetNull` for optional origin links. Add the indexes from spec §8.

- [ ] **Step 4: Run the env test to verify it passes**

Run: `pnpm --filter @fuse/config test`
Expected: PASS.

- [ ] **Step 5: Generate the migration without applying**

Run: `cd packages/database && npx prisma migrate dev --create-only --name durable_tasks`
Inspect the generated `migration.sql`: enums, tables, foreign keys, indexes, and the two `claimGeneration` columns are present. Do not hand-edit old migrations.

- [ ] **Step 6: Apply to both databases and regenerate the client**

Run:

```bash
pnpm --filter @fuse/database migrate:deploy
DATABASE_URL="${DATABASE_URL%/*}/fuse_test" pnpm --filter @fuse/database migrate:deploy
pnpm --filter @fuse/database generate
```

Set `DATABASE_URL` from `.env` first if not already exported.

- [ ] **Step 7: Verify**

Run: `pnpm --filter @fuse/database exec prisma migrate status` and the same with `DATABASE_URL` pointing at `fuse_test`. Expected: all migrations applied. Run `pnpm --filter @fuse/database typecheck`.

- [ ] **Step 8: Commit**

```bash
git add packages/database/prisma/schema.prisma packages/database/prisma/migrations packages/config/src/env.ts packages/config/src/config.test.ts .env.example scripts/init-env.ts
git commit -m "feat(database): add durable task, artifact and approval schema"
```

---

## Task 2: Contracts for tasks, approvals and artifacts

**Files:**
- Create: `packages/contracts/src/tasks.ts`, `packages/contracts/src/tasks.test.ts`
- Modify: `packages/contracts/src/index.ts`

**Interfaces:**
- Produces: `TaskStatusSchema`, `TaskStepStatusSchema`, `TaskActionSchema`, `CreateTaskInputSchema`, `ListTasksQuerySchema`, `RetentionPreviewSchema`; types `TaskStatus`, `TaskStepStatus`, `TaskAction`, `CreateTaskInput`, `ListTasksQuery`.

- [ ] **Step 1: Write the failing tests**

```ts
it("trims the instruction and defaults priority", () => {
  expect(CreateTaskInputSchema.parse({ instruction: "  do x  " })).toMatchObject({ instruction: "do x", priority: 0 });
});
it("requires an instruction", () => {
  expect(CreateTaskInputSchema.safeParse({}).success).toBe(false);
});
it("accepts only the four task actions", () => {
  expect(TaskActionSchema.parse("pause")).toBe("pause");
  expect(TaskActionSchema.safeParse("stop").success).toBe(false);
});
it("coerces the list limit", () => {
  expect(ListTasksQuerySchema.parse({ limit: "10" }).limit).toBe(10);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/contracts test`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement the schemas**

Define `CreateTaskInputSchema` with:

```ts
z.object({
  title: z.string().trim().min(1).max(120).optional(),
  instruction: z.string().trim().min(1).max(20_000),
  conversationId: z.string().min(1).max(100).optional(),
  sourceMessageId: z.string().min(1).max(100).optional(),
  priority: z.number().int().min(-100).max(100).default(0),
  idempotencyKey: z.string().min(1).max(200).optional()
})
```

Export everything through `index.ts`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @fuse/contracts test && pnpm --filter @fuse/contracts typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/tasks.ts packages/contracts/src/tasks.test.ts packages/contracts/src/index.ts
git commit -m "feat(contracts): add task and approval schemas"
```

---

## Task 3: `@fuse/queue` package and pg-boss wiring

**Files:**
- Create: `packages/queue/package.json`, `packages/queue/tsconfig.json`
- Create: `packages/queue/src/names.ts`, `packages/queue/src/config.ts`, `packages/queue/src/client.ts`, `packages/queue/src/index.ts`
- Create: `packages/queue/src/config.test.ts`, `packages/queue/src/client.test.ts`

**Interfaces:**
- Consumes: `@fuse/config`, `@fuse/observability`, `@fuse/contracts`, `pg-boss`.
- Produces: `QUEUE_NAMES`, `QueueName`, `AgentRunJobSchema`, `TaskJobSchema`, `AgentRunJobData`, `TaskJobData`, `QUEUE_OPTIONS`, `createBoss`, `createQueues`, `enqueueAgentRun`, `enqueueTask`, `stopBoss`.

- [ ] **Step 1: Add the package and dependency**

`package.json` dependencies: `@fuse/config`, `@fuse/contracts`, `@fuse/observability` (workspace), `pg-boss` `12.41.0`, `zod`. Add the standard `typecheck`/`test` scripts. Run `pnpm install`.

- [ ] **Step 2: Write the failing tests**

`config.test.ts`:

```ts
expect(QUEUE_OPTIONS[QUEUE_NAMES.taskExecute]).toMatchObject({
  policy: "short", retryLimit: 3, retryDelay: 15, retryBackoff: true,
  expireInSeconds: 3600, heartbeatSeconds: 30,
  deadLetter: QUEUE_NAMES.taskExecuteDlq, notify: true
});
expect(QUEUE_OPTIONS[QUEUE_NAMES.agentRun]).toMatchObject({
  policy: "short", retryLimit: 2, retryDelay: 10, expireInSeconds: 1800,
  heartbeatSeconds: 30, deadLetter: QUEUE_NAMES.agentRunDlq, notify: true
});
expect(TaskJobSchema.safeParse({ taskId: "" }).success).toBe(false);
```

`client.test.ts`:

```ts
const boss = { send: vi.fn().mockResolvedValue("job-1") } as unknown as PgBoss;
await enqueueTask(boss, "task-1", 5);
expect(boss.send).toHaveBeenCalledWith("task-execute", { taskId: "task-1" }, { singletonKey: "task-1", priority: 5 });
await enqueueAgentRun(boss, "run-1");
expect(boss.send).toHaveBeenCalledWith("agent-run", { runId: "run-1" }, { singletonKey: "run-1" });
```

- [ ] **Step 3: Run and verify failure**

Run: `pnpm --filter @fuse/queue test`
Expected: FAIL (modules missing).

- [ ] **Step 4: Implement the queue module**

Use the exact queue options from the spec §10.1. `createBoss` accepts:

```ts
interface BossOptions {
  connectionString: string;
  applicationName: string;
  schema?: string;        // default "pgboss"
  max?: number;
  supervise?: boolean;
  schedule?: boolean;
}
```

Construct `new PgBoss({ connectionString, schema, application_name, max, supervise, schedule, useListenNotify: true })`, log `error`, `await boss.start()`, then `createQueues(boss)`.

`enqueueTask`/`enqueueAgentRun` use `send` with `singletonKey` and `priority` (task only). `stopBoss` calls `boss.stop({ wait: true, graceful: true })` with a bounded fallback.

- [ ] **Step 5: Run tests and typecheck**

Run: `pnpm --filter @fuse/queue test && pnpm --filter @fuse/queue typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/queue pnpm-lock.yaml pnpm-workspace.yaml
git commit -m "feat(queue): add pg-boss queues and enqueue helpers"
```

---

## Task 4: Agent runtime extension points

**Files:**
- Modify: `packages/agent/src/runtime.ts`, `packages/agent/src/runtime.test.ts`, `packages/agent/src/index.ts`

**Interfaces:**
- Produces: `AgentTool`, `AgentToolContext`, `AgentToolInterrupt`, `AgentTurnInput.extraTools?`, `AgentTurnInput.excludeTools?`, `AgentTurnInput.metadata?`, `AgentTurnResult.toolResults`, `StaleClaimError` (used by workers/tasks).

- [ ] **Step 1: Write the failing tests**

Add to `runtime.test.ts`:

```ts
it("exposes an injected tool and records its result", async () => {
  const extra: AgentTool = {
    definition: { type: "function", function: { name: "custom", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
    schema: z.object({}),
    handler: vi.fn().mockResolvedValue({ value: { ok: true }, summary: "ok" })
  };
  const chatStream = vi.fn()
    .mockResolvedValueOnce({ content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "custom", arguments: {} } }] })
    .mockResolvedValueOnce({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
  const result = await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }));
  expect(extra.handler).toHaveBeenCalled();
  expect(result.toolResults).toEqual([{ name: "custom", status: "completed", summary: "ok" }]);
});

it("excludes a built-in tool", async () => {
  const chatStream = vi.fn().mockResolvedValue({ content: "done", promptTokens: 1, completionTokens: 1, toolCalls: [] });
  await runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, excludeTools: ["propose_memory"] }));
  const tools = (chatStream.mock.calls[0]?.[0] as { tools: Array<{ function: { name: string } }> }).tools;
  expect(tools.map((tool) => tool.function.name)).not.toContain("propose_memory");
});

it("propagates AgentToolInterrupt", async () => {
  const extra: AgentTool = {
    definition: { type: "function", function: { name: "needs_approval", description: "x", parameters: { type: "object", properties: {}, required: [] } } },
    schema: z.object({}),
    handler: vi.fn().mockRejectedValue(new AgentToolInterrupt("apr-1", "approval required"))
  };
  const chatStream = vi.fn().mockResolvedValueOnce({ content: "", promptTokens: 1, completionTokens: 1, toolCalls: [{ function: { name: "needs_approval", arguments: {} } }] });
  await expect(runAgentTurn(input(fakeClient({ chatStream }), { toolsEnabled: true, extraTools: [extra] }))).rejects.toBeInstanceOf(AgentToolInterrupt);
});
```

Add an assertion that a normal tool error appears in `toolResults` with `status: "failed"`.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/agent test`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement the extensions**

- Export `AgentToolContext`, `AgentTool`, `AgentToolInterrupt`, `StaleClaimError`.
- `AgentToolInterrupt` has `readonly kind = "approval"` and `constructor(readonly approvalId: string, message: string)`.
- `executeTool` rethrows `AgentToolInterrupt` before the generic error conversion.
- `runAgentTurn` merges `extraTools` after built-ins, filters `excludeTools`, and appends `{ name, status, summary }` to `toolResults` for every execution.
- `buildTools` receives `metadata` through `ToolContext`; no behavior change without it.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm --filter @fuse/agent test && pnpm --filter @fuse/agent typecheck`
Expected: PASS; existing Phase 2 tests still pass.

- [ ] **Step 5: Commit**

```bash
git add packages/agent/src/runtime.ts packages/agent/src/runtime.test.ts packages/agent/src/index.ts
git commit -m "feat(agent): add extra tools, tool results and approval interrupts"
```

---

## Task 5: Artifact path policy and atomic writes

**Files:**
- Create: `packages/artifacts/package.json`, `packages/artifacts/tsconfig.json`
- Create: `packages/artifacts/src/paths.ts`, `packages/artifacts/src/write.ts`, `packages/artifacts/src/index.ts`
- Create: `packages/artifacts/src/paths.test.ts`, `packages/artifacts/src/write.test.ts`

**Interfaces:**
- Produces: `ensureTaskRoot(workspaceRoot, taskId)`, `resolveArtifactPath(workspaceRoot, taskId, relativePath)`, `sha256(content)`, `writeArtifactFile({ workspaceRoot, taskId, relativePath, content })`.

- [ ] **Step 1: Write the failing path tests**

Use `fs.mkdtemp(path.join(os.tmpdir(), "fuse-artifacts-"))` as the workspace.

```ts
await expect(resolveArtifactPath(root, "task1", "../escape.txt")).rejects.toThrow(/outside|absolute|invalid/i);
await expect(resolveArtifactPath(root, "task1", "/etc/passwd")).rejects.toThrow(/absolute/i);
await expect(resolveArtifactPath(root, "task1", "a\0b")).rejects.toThrow(/NUL/i);
await expect(resolveArtifactPath(root, "task1", "a\\b.txt")).rejects.toThrow(/invalid/i);
await fs.symlink("/tmp", path.join(root, "task1", "link"));
await expect(resolveArtifactPath(root, "task1", "link/x")).rejects.toThrow(/outside/i);
expect(await resolveArtifactPath(root, "task1", "notes/a.txt")).toContain(path.join("task1", "notes", "a.txt"));
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/artifacts test`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement the path policy**

- `taskId` must match `/^[A-Za-z0-9_-]{1,100}$/`.
- Normalize `relativePath` to POSIX, reject absolute, backslashes, NUL, empty segments, `.` and `..`, and segments outside `/^[A-Za-z0-9._-]{1,100}$/`.
- `ensureTaskRoot` creates the workspace and `<workspace>/<taskId>` with mode `0o700`, resolves both with `realpath`, and confirms the task root is inside the workspace.
- `resolveArtifactPath` calls `ensureTaskRoot`, then `resolveInsideRoot(taskRoot, relativePath)` from `@fuse/config`, and re-checks the result is under the task root.

- [ ] **Step 4: Write the failing write tests**

```ts
const result = await writeArtifactFile({ workspaceRoot: root, taskId: "task1", relativePath: "notes/a.txt", content: "hello" });
expect(result.size).toBe(5);
expect(result.sha256).toBe(createHash("sha256").update("hello").digest("hex"));
expect(await fs.readFile(result.absolutePath, "utf8")).toBe("hello");
const again = await writeArtifactFile({ ...same });
expect(again.created).toBe(false);
await expect(writeArtifactFile({ ...same, content: "x".repeat(1024 * 1024 + 1) })).rejects.toThrow(/1 MiB/);
```

- [ ] **Step 5: Implement `writeArtifactFile`**

Create parent directories after resolving. Write to `<target>.tmp-<randomUUID()>`, then `rename`. If the target exists with the same SHA-256, return `created: false` without rewriting. Reject content over 1 MiB.

- [ ] **Step 6: Run tests, typecheck, commit**

Run: `pnpm --filter @fuse/artifacts test && pnpm --filter @fuse/artifacts typecheck`

```bash
git add packages/artifacts pnpm-lock.yaml
git commit -m "feat(artifacts): add confined atomic artifact writes"
```

---

## Task 6: Artifact retention

**Files:**
- Create: `packages/artifacts/src/retention.ts`, `packages/artifacts/src/retention.test.ts`
- Modify: `packages/artifacts/src/index.ts`

**Interfaces:**
- Consumes: `db` from `@fuse/database`, `resolveArtifactPath`.
- Produces: `selectExpiredArtifacts(items, now)`, `planArtifactCleanup({ now?, limit? })`, `deleteExpiredArtifacts({ confirm, now? })`.

- [ ] **Step 1: Write the failing tests**

```ts
expect(selectExpiredArtifacts([
  { id: "a", expiresAt: new Date("2026-01-01"), deletedAt: null, size: 10 },
  { id: "b", expiresAt: null, deletedAt: null, size: 20 },
  { id: "c", expiresAt: new Date("2026-01-01"), deletedAt: new Date("2026-02-01"), size: 30 }
], new Date("2026-03-01")).map((item) => item.id)).toEqual(["a"]);
await expect(deleteExpiredArtifacts({ confirm: false })).rejects.toThrow(/confirm/i);
```

Add an integration-style test with a temp workspace and a real `Artifact` row: delete sets `deletedAt` and removes the file.

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/artifacts test`
Expected: FAIL.

- [ ] **Step 3: Implement**

`planArtifactCleanup` queries `db.artifact.findMany({ where: { expiresAt: { lt: now }, deletedAt: null } })`, returns `{ count, bytes, items }`. `deleteExpiredArtifacts` requires `confirm === true`, resolves each path with `resolveArtifactPath(FUSE_WORKSPACE_DIR, taskId, relativePath)`, removes the file with `force: true`, and updates `deletedAt`. Record an `AuditEvent` `artifact_cleanup`.

- [ ] **Step 4: Run tests, typecheck, commit**

```bash
git add packages/artifacts/src/retention.ts packages/artifacts/src/retention.test.ts packages/artifacts/src/index.ts
git commit -m "feat(artifacts): add retention planning and cleanup"
```

---

## Task 7: Task state machine and action rules

**Files:**
- Create: `packages/tasks/package.json`, `packages/tasks/tsconfig.json`
- Create: `packages/tasks/src/state.ts`, `packages/tasks/src/state.test.ts`, `packages/tasks/src/index.ts`

**Interfaces:**
- Produces: `TaskTransitionError`, `canTaskAction(status, action)`, `assertTaskAction(status, action)`, `RESETTABLE_STEP_STATUSES`.

- [ ] **Step 1: Write the failing table test**

```ts
it.each([
  ["PENDING", "pause", true], ["PENDING", "cancel", true], ["PENDING", "resume", false],
  ["RUNNING", "pause", true], ["RUNNING", "cancel", true], ["RUNNING", "retry", false],
  ["PAUSED", "resume", true], ["PAUSED", "cancel", true], ["PAUSED", "retry", false],
  ["COMPLETED", "retry", false], ["FAILED", "retry", true], ["CANCELLED", "retry", true]
] as const)("canTaskAction(%s, %s) === %s", (status, action, expected) => {
  expect(canTaskAction(status, action)).toBe(expected);
});
expect(RESETTABLE_STEP_STATUSES).toEqual(["FAILED", "RUNNING", "WAITING_APPROVAL", "SKIPPED"]);
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/tasks test`
Expected: FAIL.

- [ ] **Step 3: Implement**

Use the allowed-action map from spec §9.6. `assertTaskAction` throws `TaskTransitionError` with `code: "INVALID_TASK_TRANSITION"` and a message naming the status and action.

- [ ] **Step 4: Run tests, typecheck, commit**

```bash
git add packages/tasks
git commit -m "feat(tasks): add task state machine"
```

---

## Task 8: Claim fencing, logs, checkpoints and user actions

**Files:**
- Create: `packages/tasks/src/claim.ts`, `packages/tasks/src/log.ts`, `packages/tasks/src/checkpoint.ts`, `packages/tasks/src/actions.ts`
- Create: `packages/tasks/src/history.ts` (move `visibleBranch` from `apps/worker/src/history.ts`)
- Create: `packages/tasks/src/claim.test.ts`, `packages/tasks/src/log.test.ts`, `packages/tasks/src/actions.test.ts`, `packages/tasks/src/history.test.ts`
- Modify: `apps/worker/src/history.ts` to re-export from `@fuse/tasks`, or update imports

**Interfaces:**
- Consumes: `db`, `StaleClaimError` from `@fuse/agent`.
- Produces: `claimTask(taskId, workerId, staleMs?)`, `withClaim(taskId, generation, fn)`, `heartbeatTask`, `appendTaskLog(taskId, generation | null, entry)`, `writeTaskCheckpoint(taskId, generation, stepId, state)`, `loadResumeState(taskId)`, `applyTaskAction(taskId, action)`, `visibleBranch`.

- [ ] **Step 1: Write the failing integration tests**

Create `tests/integration/tasks-fencing.test.ts` using the `fuse_test` DB:

```ts
it("claims a pending task and increments the generation", async () => {
  const claimed = await claimTask(task.id, "worker-a");
  expect(claimed?.generation).toBe(1);
  expect(claimed?.task.status).toBe("RUNNING");
});
it("rejects a fresh RUNNING task and allows a stale one", async () => {
  await claimTask(task.id, "worker-a");
  expect(await claimTask(task.id, "worker-b")).toBeNull();
  await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
  expect((await claimTask(task.id, "worker-b", 30_000))?.generation).toBe(2);
});
it("stale generation cannot write a log or checkpoint", async () => {
  const first = await claimTask(task.id, "worker-a");
  await db.task.update({ where: { id: task.id }, data: { heartbeatAt: new Date(Date.now() - 60_000) } });
  await claimTask(task.id, "worker-b", 30_000);
  await expect(appendTaskLog(task.id, first!.generation, { level: "info", type: "x", message: "x" })).rejects.toBeInstanceOf(StaleClaimError);
  await expect(writeTaskCheckpoint(task.id, first!.generation, null, {})).rejects.toBeInstanceOf(StaleClaimError);
});
it("allocates unique log and checkpoint sequences", async () => {
  const claimed = await claimTask(task.id, "worker-a");
  await appendTaskLog(task.id, claimed!.generation, { level: "info", type: "a", message: "a" });
  await appendTaskLog(task.id, claimed!.generation, { level: "info", type: "b", message: "b" });
  expect((await db.taskLog.findMany({ where: { taskId: task.id }, orderBy: { sequence: "asc" } })).map((log) => log.sequence)).toEqual([1, 2]);
});
```

Add action tests: `pause` from PENDING sets PAUSED; `resume` from PAUSED sets PENDING and clears flags; `cancel` from RUNNING sets `cancelRequested`; `retry` from FAILED resets `SKIPPED` steps to PENDING and keeps COMPLETED; invalid action throws.

- [ ] **Step 2: Run and verify failure**

Run: `set -a; . ./.env; set +a; export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"; pnpm test:integration -- tests/integration/tasks-fencing.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement claim and fencing**

`claimTask` uses the spec §9.2 predicate and increments `claimGeneration`. `withClaim` runs a transaction, executes:

```ts
const fenced = await tx.task.updateMany({
  where: { id: taskId, claimGeneration: generation },
  data: { heartbeatAt: new Date() }
});
if (fenced.count !== 1) throw new StaleClaimError();
return fn(tx);
```

`appendTaskLog` and `writeTaskCheckpoint` use `withClaim` (when a generation is given) and increment the corresponding `Task` counter in the same transaction, then insert the row. With `generation === null`, they increment without the fence for user/API actions.

- [ ] **Step 4: Implement `applyTaskAction`**

Per spec §9.6. `retry` resets `RESETTABLE_STEP_STATUSES` to `PENDING`, keeps `COMPLETED`, clears `error`/`result`/`workerId`/`heartbeatAt`/`completedAt`, sets `PENDING`. `cancel` from a non-running state sets `CANCELLED` and marks pending steps `SKIPPED`. Every action writes a system log.

- [ ] **Step 5: Move `visibleBranch`**

Move `apps/worker/src/history.ts` and its test to `packages/tasks/src/history.ts` / `history.test.ts`; export from `@fuse/tasks`; update `apps/worker/src/index.ts` to import from `@fuse/tasks`. Task creation uses it to freeze history at the source message.

- [ ] **Step 6: Run tests and typecheck**

Run: `pnpm --filter @fuse/tasks test && pnpm --filter @fuse/tasks typecheck` and the integration file.
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/tasks apps/worker/src/history.ts apps/worker/src/history.test.ts apps/worker/src/index.ts tests/integration/tasks-fencing.test.ts
git commit -m "feat(tasks): add claim fencing, logs, checkpoints and actions"
```

---

## Task 9: Task planner

**Files:**
- Create: `packages/tasks/src/planner.ts`, `packages/tasks/src/planner.test.ts`
- Modify: `packages/tasks/src/index.ts`

**Interfaces:**
- Produces: `PlanStep = { title: string; instruction: string }`, `planTask({ instruction, client, signal? })`.

- [ ] **Step 1: Write the failing tests**

```ts
it("uses the planner JSON", async () => {
  const client = fakeClient({ chat: vi.fn().mockResolvedValue({ content: JSON.stringify({ goal: "g", steps: [{ title: "one", instruction: "do one" }] }), promptTokens: 1, completionTokens: 1 }) });
  expect(await planTask({ instruction: "do it", client })).toEqual([{ title: "one", instruction: "do one" }]);
});
it("falls back to one step on malformed JSON", async () => {
  const client = fakeClient({ chat: vi.fn().mockResolvedValue({ content: "not json", promptTokens: 1, completionTokens: 1 }) });
  expect(await planTask({ instruction: "do it", client })).toEqual([{ title: "Do the task", instruction: "do it" }]);
});
it("caps at seven steps", async () => {
  const steps = Array.from({ length: 8 }, (_, index) => ({ title: `s${index}`, instruction: `i${index}` }));
  const client = fakeClient({ chat: vi.fn().mockResolvedValue({ content: JSON.stringify({ goal: "g", steps }), promptTokens: 1, completionTokens: 1 }) });
  expect((await planTask({ instruction: "do it", client })).length).toBe(1);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/tasks test`
Expected: FAIL.

- [ ] **Step 3: Implement**

Resolve FAST, falling back to PRIMARY; use `client.chat(model, [...], signal, { format: "json" })`. Zod-validate `{ goal, steps: [{ title, instruction }] }` with `.min(1).max(7)`. Any failure returns the single fallback step. No tools required.

- [ ] **Step 4: Run tests, typecheck, commit**

```bash
git add packages/tasks/src/planner.ts packages/tasks/src/planner.test.ts packages/tasks/src/index.ts
git commit -m "feat(tasks): add task planner with fallback"
```

---

## Task 10: Approvals and renewal

**Files:**
- Create: `packages/tasks/src/approvals.ts`, `packages/tasks/src/approvals.test.ts`
- Modify: `packages/tasks/src/index.ts`

**Interfaces:**
- Produces: `isApprovalValid(approval, now?)`, `findValidApproval(taskId, kind, now?)`, `requestArtifactApproval({ taskId, stepId, requestedPaths, ttlHours })`, `decideApproval({ approvalId, decision, ttlHours })`, `expireApprovals(now?)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("never treats an expired APPROVED grant as valid", () => {
  expect(isApprovalValid({ status: "APPROVED", expiresAt: new Date("2026-01-01") }, new Date("2026-02-01"))).toBe(false);
  expect(isApprovalValid({ status: "APPROVED", expiresAt: null }, new Date("2026-02-01"))).toBe(true);
  expect(isApprovalValid({ status: "PENDING", expiresAt: null }, new Date())).toBe(false);
});
it("approving resumes the paused task and sets a fresh grant window", async () => { /* create task PAUSED + step WAITING_APPROVAL + PENDING approval; decideApproval approve; expect APPROVED, expiresAt > now, task PENDING, step PENDING */ });
it("rejecting fails the task", async () => { /* decideApproval reject; expect task FAILED, step FAILED */ });
it("expiring a pending approval fails the paused task", async () => { /* PENDING approval past expiresAt; expireApprovals; expect EXPIRED, task FAILED */ });
it("a retry after an expired grant creates a new approval linked to the old one", async () => { /* APPROVED past expiresAt; requestArtifactApproval; expect new PENDING with renewedFromId */ });
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/tasks test`
Expected: FAIL.

- [ ] **Step 3: Implement**

`isApprovalValid` requires `status === "APPROVED"` and `expiresAt === null || expiresAt > now`. `findValidApproval` filters by kind/task and uses `isApprovalValid`. `requestArtifactApproval` reuses a pending row, otherwise creates one with `expiresAt = now + ttlHours` and `renewedFromId` set to the most recent expired approved row. `decideApproval` sets `decidedAt`, `decidedBy: "user"`, and on approve `expiresAt = now + ttlHours`; updates the linked step/task; writes a system log. `expireApprovals` marks PENDING rows past expiry `EXPIRED` and fails the linked task; it also marks APPROVED rows past expiry `EXPIRED` without reactivating them.

- [ ] **Step 4: Run tests, typecheck, commit**

```bash
git add packages/tasks/src/approvals.ts packages/tasks/src/approvals.test.ts packages/tasks/src/index.ts
git commit -m "feat(tasks): add artifact approvals and renewal"
```

---

## Task 11: `write_artifact` tool

**Files:**
- Create: `packages/tasks/src/artifact-tool.ts`, `packages/tasks/src/artifact-tool.test.ts`
- Modify: `packages/tasks/src/index.ts`

**Interfaces:**
- Consumes: `AgentTool`, `AgentToolInterrupt`, `findValidApproval`, `requestArtifactApproval`, `withClaim`, `appendTaskLog`, `writeArtifactFile`, `sha256`.
- Produces: `createWriteArtifactTool({ taskId, stepId, generation, workspaceRoot, retentionDays, approvalTtlHours })`, `artifactIdempotencyKey(taskId, path, sha)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("interrupts and requests approval when no valid grant exists", async () => {
  const tool = createWriteArtifactTool({ ...fixture });
  await expect(tool.handler({ path: "pong.txt", content: "pong" }, context)).rejects.toBeInstanceOf(AgentToolInterrupt);
  expect((await db.approval.findMany({ where: { taskId, status: "PENDING" } })).length).toBe(1);
});
it("writes, checksums and records with a valid grant", async () => {
  const tool = createWriteArtifactTool({ ...fixture });
  const output = await tool.handler({ path: "pong.txt", content: "pong" }, context) as { value: { sha256: string } };
  expect(output.value.sha256).toBe(createHash("sha256").update("pong").digest("hex"));
  expect(await db.artifact.findUnique({ where: { taskId_relativePath: { taskId, relativePath: "pong.txt" } } })).not.toBeNull();
});
it("does not reuse an expired grant", async () => {
  /* APPROVED past expiresAt; expect interrupt and a new PENDING approval with renewedFromId */
});
it("records nothing when the claim is stale", async () => {
  /* claim worker-b; call tool with worker-a generation; expect StaleClaimError and no Artifact row */
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/tasks test`
Expected: FAIL.

- [ ] **Step 3: Implement**

Definition name `write_artifact`; params `{ path, content, mimeType? }`; Zod max 1 MiB content. Handler:

1. Validate the path with `writeArtifactFile` helpers (or call it after approval; validate first).
2. `findValidApproval(taskId, "ARTIFACT_WRITE")`; if none, `requestArtifactApproval` and throw `new AgentToolInterrupt(approval.id, "Artifact write requires approval.")`.
3. `writeArtifactFile` → result.
4. `withClaim(taskId, generation, tx => { upsert Artifact; upsert ToolExecution by `artifactIdempotencyKey`; append log "artifact.written" })`.
5. Return `{ path, size, sha256 }` and summary.

The approval payload scope is `{ scope: "task-workspace", directory: taskId, requestedPaths: [path] }`.

- [ ] **Step 4: Run tests, typecheck, commit**

```bash
git add packages/tasks/src/artifact-tool.ts packages/tasks/src/artifact-tool.test.ts packages/tasks/src/index.ts
git commit -m "feat(tasks): add approved idempotent artifact tool"
```

---

## Task 12: Task executor and dead-letter failure

**Files:**
- Create: `packages/tasks/src/executor.ts`, `packages/tasks/src/dlq.ts`, `packages/tasks/src/executor.test.ts`
- Modify: `packages/tasks/src/index.ts`
- Create: `tests/integration/task-executor.test.ts`

**Interfaces:**
- Consumes: `runAgentTurn`, `AgentToolInterrupt`, `planTask`, `claimTask` output, `withClaim`, `appendTaskLog`, `writeTaskCheckpoint`, `createWriteArtifactTool`.
- Produces: `executeTask(input): Promise<TaskExecutionOutcome>`, `buildStepPrompt(input)`, `failTaskFromDlq(taskId, message?)`, `TaskExecutionInput`.

- [ ] **Step 1: Write the failing prompt test**

```ts
it("includes the goal, step, and prior outputs", () => {
  const prompt = buildStepPrompt({
    task: { title: "T", instruction: "Goal", plan: null } as Task,
    step: { ordinal: 2, title: "Second", instruction: "Do second" } as TaskStep,
    priorOutputs: ["first done"]
  });
  expect(prompt).toContain("Goal");
  expect(prompt).toContain("Second");
  expect(prompt).toContain("first done");
});
```

- [ ] **Step 2: Write the failing integration tests**

Use a real `fuse_test` task and a fake `runTurn` injected through `TaskExecutionInput.runTurn`:

```ts
it("plans, runs every step and completes", async () => {
  const runTurn = vi.fn().mockResolvedValue({ content: "ok", promptTokens: 1, completionTokens: 1, citations: [], toolCalls: 0, toolResults: [] });
  const outcome = await executeTask({ ...fixture, runTurn });
  expect(outcome).toBe("COMPLETED");
  expect(runTurn).toHaveBeenCalledTimes(2);
  expect((await db.task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe("COMPLETED");
});
it("skips completed steps on resume", async () => { /* mark step 1 COMPLETED; execute; expect runTurn once for step 2 */ });
it("pauses on AgentToolInterrupt", async () => { /* runTurn rejects with AgentToolInterrupt; expect PAUSED, step WAITING_APPROVAL */ });
it("resets to PENDING and fails the step on a normal error", async () => { /* runTurn rejects Error; expect task PENDING, step FAILED, rejects */ });
it("fails a step when the last write_artifact tool failed", async () => { /* runTurn returns toolResults with failed write_artifact; expect step FAILED */ });
it("writes nothing when jobSignal aborted", async () => { /* abort before step; expect status/step unchanged */ });
it("returns CANCELLED on cancelSignal", async () => { /* abort cancel; expect CANCELLED */ });
```

- [ ] **Step 3: Run and verify failure**

Run: `set -a; . ./.env; set +a; export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"; pnpm test:integration -- tests/integration/task-executor.test.ts`
Expected: FAIL.

- [ ] **Step 4: Implement `executeTask`**

Follow spec §9.3–§9.5 and §9.10:

- If `task.plan` is null, call `planTask`, persist `plan` + steps under `withClaim`, log `task.plan.created`.
- Load steps ordered by ordinal; skip `COMPLETED`; reset `RUNNING`/`WAITING_APPROVAL` to `PENDING`.
- Between steps: check `cancelSignal` → `CANCELLED`; check `pauseRequested` → `PAUSED`.
- Build the step prompt with the task goal, step instruction and prior outputs.
- Call `runTurn` (default `runAgentTurn`) with `runId: step.id`, `conversationId: task.conversationId ?? "task"`, `history: input.linkedHistory`, `extraTools: [createWriteArtifactTool(...)]`, `excludeTools: ["propose_memory"]`, `jobSignal`/`cancelSignal` combined into `signal`, and an `onEvent` that maps `tool.started`/`tool.result`/`citation`/`retrieval.unavailable` to `appendTaskLog` (ignore `message.delta`).
- Apply the artifact success criterion from `toolResults`.
- Save output, step `COMPLETED`, checkpoint, log.
- After all steps: task `COMPLETED`, result, completedAt, checkpoint, log.
- On `AgentToolInterrupt`: step `WAITING_APPROVAL`, task `PAUSED`, checkpoint, log, return `PAUSED`.
- On cancel: step `PENDING`, task `CANCELLED`, checkpoint, return `CANCELLED`.
- On other error: step `FAILED`, task `PENDING` with error, log, throw.
- If `jobSignal.aborted`, return `RUNNING` without writes.

`failTaskFromDlq` marks a task FAILED only if it is `PENDING`/`RUNNING` with a stale heartbeat (no fresh newer claim); otherwise no-op. Return whether it changed anything.

- [ ] **Step 5: Run tests, typecheck, commit**

```bash
git add packages/tasks/src/executor.ts packages/tasks/src/dlq.ts packages/tasks/src/executor.test.ts packages/tasks/src/index.ts tests/integration/task-executor.test.ts
git commit -m "feat(tasks): add checkpointed task executor and DLQ failure"
```

---

## Task 13: Worker composition root

**Files:**
- Modify: `packages/agent/src/runtime.ts` (`recordAgentRunEvent` accepts an optional `claimGeneration`)
- Create: `apps/worker/src/run-handler.ts`, `apps/worker/src/task-handler.ts`, `apps/worker/src/maintenance.ts`
- Modify: `apps/worker/src/index.ts`
- Create: `apps/worker/src/run-handler.test.ts`

**Interfaces:**
- Consumes: `@fuse/queue`, `@fuse/tasks`, `@fuse/agent`, `@fuse/database`, `@fuse/ollama`.
- Produces: `handleAgentRun(job, deps)`, `handleTask(job, deps)`, `reconcileQueuedWork(boss)`, `runMaintenance()`.

- [ ] **Step 1: Write the failing run-handler test**

```ts
it("acks without writing when the run claim is stale", async () => {
  /* create QUEUED run, claim it, then call handleAgentRun with a stale generation; expect no status change */
});
it("resets a retryable failure to QUEUED", async () => {
  /* fake runTurn rejects; expect run.status QUEUED, error set, error thrown */
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm --filter @fuse/worker test`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement the agent-run handler**

Move the existing `claimRun` body into `apps/worker/src/run-handler.ts` with an atomic claim:

```ts
const claimed = await db.agentRun.updateMany({
  where: { id: runId, status: "QUEUED" },
  data: { status: "RUNNING", workerId, startedAt: now, heartbeatAt: now, attempt: { increment: 1 }, claimGeneration: { increment: 1 } }
});
if (claimed.count !== 1) return;
```

Read the run and generation; run `runAgentTurn`; persist the assistant message and completion inside a transaction that first does `agentRun.updateMany({ where: { id, claimGeneration: generation, status: "RUNNING" }, ... })` and throws `StaleClaimError` if it does not match. On a retryable error, reset to `QUEUED` (clear `workerId`/`heartbeatAt`) and throw. On `job.signal`, return without writes. Keep memory proposals and summaries, but fence their events with the generation.

- [ ] **Step 4: Implement the task handler**

```ts
export interface TaskHandlerDeps {
  workerId: string;
  ollama: OllamaClient;
  workspaceRoot: string;
  retentionDays: number;
  approvalTtlHours: number;
  runTurn?: typeof runAgentTurn;
}
export async function handleTask(job: Job<TaskJobData>, deps: TaskHandlerDeps): Promise<void>
```

Parse the payload, `claimTask`, load the PRIMARY role (fail the task if missing or non-tool-capable), load linked history with `visibleBranch`, create a cancel `AbortController` polled from `cancelRequested`, and call `executeTask` with `job.signal` and the cancel signal. On `StaleClaimError`, return silently.

- [ ] **Step 5: Implement maintenance**

- `reconcileQueuedWork(boss)`: re-send `Task` rows `PENDING` older than 30s and `AgentRun` rows `QUEUED` older than 30s. `singletonKey` makes this idempotent.
- `runMaintenance()`: `expireApprovals()`; log counts.
- Remove the old 1s poll loop and `reapStaleRuns` attempt-limit path.

- [ ] **Step 6: Rewrite `apps/worker/src/index.ts`**

Start the boss with `applicationName: "fuse-worker"`, `supervise: true`, `schedule: true`. Register:

```ts
await boss.work(QUEUE_NAMES.agentRun, { batchSize: 1 }, ([job]) => handleAgentRun(job, deps));
await boss.work(QUEUE_NAMES.taskExecute, { batchSize: 1 }, ([job]) => handleTask(job, deps));
await boss.work(QUEUE_NAMES.agentRunDlq, { batchSize: 1 }, ([job]) => markAgentRunFailed(job));
await boss.work(QUEUE_NAMES.taskExecuteDlq, { batchSize: 1 }, ([job]) => failTaskFromDlq(job.data.taskId, job.output?.message));
```

Keep `WorkerHeartbeat`, run reconciliation on start and every 60s, run approval expiry every 60s, and `stopBoss` on `SIGINT`/`SIGTERM`.

- [ ] **Step 7: Run tests, typecheck, commit**

Run: `pnpm --filter @fuse/worker test && pnpm --filter @fuse/worker typecheck`
Expected: PASS.

```bash
git add apps/worker packages/agent/src/runtime.ts
git commit -m "feat(worker): run agent runs and tasks through pg-boss"
```

---

## Task 14: pg-boss and task-engine integration

**Files:**
- Create: `tests/integration/tasks-pgboss.test.ts`
- Modify: `tests/integration/setup-env.ts` if it needs the new env defaults

**Interfaces:**
- Consumes: `createBoss`, `enqueueTask`, `handleTask`, `executeTask`, `failTaskFromDlq`.

- [ ] **Step 1: Write the failing integration tests**

Use `createBoss({ connectionString: process.env.DATABASE_URL_TEST!, applicationName: "fuse-test", schema: "pgboss_test", supervise: false, schedule: false })`.

```ts
it("delivers a task job and claims it once", async () => {
  await enqueueTask(boss, task.id);
  const jobs = await boss.fetch(QUEUE_NAMES.taskExecute, { batchSize: 1 });
  expect(jobs?.[0]?.data).toEqual({ taskId: task.id });
  expect(await claimTask(task.id, "worker-a")).not.toBeNull();
  expect(await claimTask(task.id, "worker-b")).toBeNull();
});
it("re-sends PENDING work idempotently", async () => {
  await enqueueTask(boss, task.id);
  expect(await enqueueTask(boss, task.id)).toBeNull();
});
it("dead-letters exhausted work and fails the task", async () => { /* send with retryLimit 0 to a test queue whose handler throws; work the DLQ; expect FAILED */ });
it("survives a simulated restart", async () => { /* execute with a fake runTurn that completes step 1 then throws; reset to PENDING; execute again; step 1 not repeated */ });
```

Drop `pgboss_test` in `afterAll` with `db.$executeRawUnsafe('DROP SCHEMA IF EXISTS pgboss_test CASCADE')`.

- [ ] **Step 2: Run and verify failure**

Run: `set -a; . ./.env; set +a; export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"; pnpm test:integration -- tests/integration/tasks-pgboss.test.ts`
Expected: FAIL (test file missing).

- [ ] **Step 3: Implement the tests and fix integration issues**

Keep the schema isolated; never touch `fuse`. Assert queue payloads, duplicate delivery, DLQ failure, restart resume and reconciliation.

- [ ] **Step 4: Run the full integration suite**

Run: `pnpm test:integration`
Expected: all files pass.

- [ ] **Step 5: Commit**

```bash
git add tests/integration/tasks-pgboss.test.ts tests/integration/setup-env.ts
git commit -m "test: cover pg-boss delivery and task recovery"
```

---

## Task 15: Task, approval and retention APIs

**Files:**
- Create: `apps/web/src/lib/queue.ts`, `apps/web/src/lib/tasks.ts`
- Create: `apps/web/src/app/api/v1/tasks/route.ts`, `apps/web/src/app/api/v1/tasks/[id]/route.ts`
- Create: `apps/web/src/app/api/v1/tasks/[id]/steps/route.ts`, `.../logs/route.ts`, `.../checkpoints/route.ts`, `.../events/route.ts`
- Create: `apps/web/src/app/api/v1/tasks/[id]/pause/route.ts`, `.../resume/route.ts`, `.../cancel/route.ts`, `.../retry/route.ts`
- Create: `apps/web/src/app/api/v1/tasks/[id]/artifacts/route.ts`, `.../artifacts/[artifactId]/download/route.ts`
- Create: `apps/web/src/app/api/v1/approvals/route.ts`, `.../approvals/[id]/approve/route.ts`, `.../reject/route.ts`
- Create: `apps/web/src/app/api/v1/artifacts/retention/route.ts`
- Create: `tests/integration/tasks-api.test.ts`

**Interfaces:**
- Consumes: `getBoss`, `enqueueTask`, `createTask`, `getTaskDetail`, `applyTaskAction`, `decideApproval`, `planArtifactCleanup`, `deleteExpiredArtifacts`.
- Produces: the API surface in spec §12.

- [ ] **Step 1: Write the failing service tests**

`apps/web/src/lib/tasks.ts`:

```ts
export interface CreateTaskDeps { inspectModel: (model: string) => Promise<{ capabilities: string[] }>; enqueue?: (taskId: string, priority: number) => Promise<unknown>; }
export async function createTask(input: CreateTaskInput, deps: CreateTaskDeps): Promise<Task>;
export async function getTaskDetail(taskId: string): Promise<TaskDetail | null>;
```

Tests:

```ts
it("rejects creation when PRIMARY lacks tools", async () => {
  /* insert PRIMARY role; inspectModel -> ["completion"]; expect code MODEL_LACKS_TOOLS */
});
it("creates a task and origin link", async () => {
  /* inspectModel -> ["tools"]; expect task row + ConversationTaskLink */
});
it("returns the existing task for a duplicate idempotency key", async () => { /* second call returns the same id */ });
it("freezes the source message when none is supplied", async () => { /* conversation with two visible messages; expect sourceMessageId = last id */ });
```

- [ ] **Step 2: Run and verify failure**

Run: `set -a; . ./.env; set +a; export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"; pnpm test:integration -- tests/integration/tasks-api.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the web task service and queue singleton**

`apps/web/src/lib/queue.ts` lazily starts a boss with `applicationName: "fuse-web"`, `supervise: false`, `schedule: false`; keep it on `globalThis` in development. `createTask` implements spec §9.9 and §12, including the 409/422 gate, idempotency, transaction, source-message freeze and enqueue.

- [ ] **Step 4: Implement the routes**

Each mutation calls `isSameOriginMutation`, parses Zod input, and returns `{ error: { code, message } }` with the right status. The detail route returns task + steps + last 20 checkpoints + last 50 logs + non-deleted artifacts + pending/recent approvals. The events route replays `TaskLog` after the cursor and closes on terminal status. The download route resolves through `resolveArtifactPath` and sets `Content-Disposition: attachment`.

- [ ] **Step 5: Implement approvals and retention routes**

Approvals use `decideApproval`; approve enqueues the task. Retention `GET` returns the preview; `DELETE` requires `{ confirm: true }` and calls `deleteExpiredArtifacts`.

- [ ] **Step 6: Write and run route tests**

```ts
it("rejects cross-origin mutations", async () => { /* Origin mismatch -> 403 */ });
it("rejects an invalid create body", async () => { /* {} -> 422 */ });
it("returns 422 when the model lacks tools", async () => { /* seeded role -> 422 MODEL_LACKS_TOOLS */ });
it("returns 409 for an invalid action", async () => { /* COMPLETED + retry -> 409 */ });
```

Run: `pnpm test:integration -- tests/integration/tasks-api.test.ts`
Expected: PASS.

- [ ] **Step 7: Typecheck, build, commit**

Run: `pnpm --filter @fuse/web typecheck` (or `pnpm typecheck`) and `pnpm build`.

```bash
git add apps/web/src/lib apps/web/src/app/api/v1/tasks apps/web/src/app/api/v1/approvals apps/web/src/app/api/v1/artifacts tests/integration/tasks-api.test.ts
git commit -m "feat(web): add task, approval and retention APIs"
```

---

## Task 16: Task Center and chat integration

**Files:**
- Create: `apps/web/src/app/tasks/page.tsx`, `apps/web/src/components/task-center.tsx`, `apps/web/src/components/task-detail.tsx`
- Modify: `apps/web/src/app/globals.css`
- Modify: `apps/web/src/components/chat-workspace.tsx`, `memory-workspace.tsx`, `command-center.tsx`, `setup-workspace.tsx` (nav links)
- Modify: `tests/e2e/shell.spec.ts`

**Interfaces:**
- Consumes: the API surface from Task 15.

- [ ] **Step 1: Write the failing e2e test**

Add to `tests/e2e/shell.spec.ts`:

```ts
test("task center is reachable from the shell", async ({ page }) => {
  await page.goto("/command-center");
  await expect(page.getByRole("link", { name: /Tasks/ })).toHaveAttribute("href", "/tasks");
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Tasks" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /instruction/i })).toBeVisible();
});
```

- [ ] **Step 2: Run and verify failure**

Run: `pnpm test:e2e -- tests/e2e/shell.spec.ts`
Expected: FAIL (route/link missing).

- [ ] **Step 3: Implement the Task Center**

Client component with:

- Filters/lanes: Pending, Running, Paused, Completed, Failed, Cancelled.
- Create form: instruction, optional title, priority; disabled with a Setup link when `POST /tasks` returns 409/422.
- Detail: status and actions; steps with status/output; checkpoints timeline; logs; artifacts with size/checksum/download; approvals with Approve/Reject; error banner with Retry.
- Polling every 2s while a selected task is active; stop on terminal.
- Retention panel: preview count/bytes, confirm cleanup.
- Empty state.

Use existing design tokens/classes; add only the CSS the layout needs.

- [ ] **Step 4: Add navigation and chat integration**

Add `Tasks` links to the headers of Chat, Memory, Command Center and Setup. In `chat-workspace.tsx`, add a “Create task” action per message that posts `{ instruction: message.content, conversationId, sourceMessageId: message.id }` and shows a link to `/tasks`. Show a small task-created notice.

- [ ] **Step 5: Run e2e and build**

Run: `pnpm build && pnpm test:e2e -- tests/e2e/shell.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/app/tasks apps/web/src/components apps/web/src/app/globals.css tests/e2e/shell.spec.ts
git commit -m "feat(web): add Task Center and create-task actions"
```

---

## Task 17: Retention script and phase report

**Files:**
- Create: `scripts/artifact-retention.ts`, `scripts/artifact-retention.test.ts`
- Create: `docs/phase-reports/phase-3.md`
- Modify: `docs/superpowers/plans/2026-12-08-fuse-phase-3-durable-tasks.md` (mark completed)

**Interfaces:**
- Consumes: `planArtifactCleanup`, `deleteExpiredArtifacts`.

- [ ] **Step 1: Write the failing argument test**

```ts
expect(parseArgs([])).toEqual({ confirm: false });
expect(parseArgs(["--confirm"])).toEqual({ confirm: true });
expect(() => parseArgs(["--nope"])).toThrow(/unknown/i);
```

- [ ] **Step 2: Implement the script**

Load env, print the preview (`count`, `bytes`, sample paths), and delete only with `--confirm`. Exit non-zero on failure. Record an audit event via `deleteExpiredArtifacts`.

- [ ] **Step 3: Run the script dry-run and the test**

Run: `pnpm tsx scripts/artifact-retention.ts` (dry-run; make no changes) and `npx vitest run scripts/artifact-retention.test.ts`.

- [ ] **Step 4: Write `docs/phase-reports/phase-3.md`**

Cover: what changed, migrations applied, test counts, pg-boss queues, the two safeguards (fencing, approval renewal), live smoke results, limitations (e.g. orphan artifacts, single-worker assumptions), and the exact commands run. Update the Phase 3 plan status.

- [ ] **Step 5: Commit**

```bash
git add scripts/artifact-retention.ts scripts/artifact-retention.test.ts docs/phase-reports/phase-3.md docs/superpowers/plans/2026-12-08-fuse-phase-3-durable-tasks.md
git commit -m "docs: add Phase 3 report and retention script"
```

---

## Task 18: Full verification and live smoke

**Files:**
- Modify only what the verification uncovers.

- [ ] **Step 1: Run the full automated suite**

Run, in order:

```bash
pnpm typecheck
pnpm test
set -a; . ./.env; set +a
export DATABASE_URL_TEST="${DATABASE_URL%/*}/fuse_test"
pnpm test:integration
pnpm build
```

Expected: typecheck passes; unit tests pass; integration tests pass; web builds with the new routes.

- [ ] **Step 2: Live smoke with a tool-capable model**

1. Confirm `gpt-oss:20b` is installed (`ollama list`).
2. Temporarily set `ModelRole` PRIMARY to `gpt-oss:20b`.
3. Start the worker (`cd apps/worker && npx tsx src/index.ts`).
4. In the UI or via API, create: “Create pong.txt containing exactly pong, then confirm the file exists.”
5. Verify `RUNNING` → `PAUSED` (`approval.required`) → approve → `COMPLETED`; the artifact exists with the expected SHA-256.
6. Create a second task, wait for step 1, `SIGKILL` the worker, restart it, verify the completed step is not repeated and the task completes.
7. Pause/resume and cancel a third task.
8. Remove the temporary role and test rows; stop the worker.

- [ ] **Step 3: Record results and commit fixes**

Update `docs/phase-reports/phase-3.md` with the live results and any deviations. Commit:

```bash
git add docs/phase-reports/phase-3.md
git commit -m "docs: record Phase 3 live verification"
```

---

## Self-Review Notes

- **Spec coverage:** data model (Task 1), queue (3), runtime tools (4, 11), artifacts/retention/fencing (5, 6, 11), planner/executor (9, 12), recovery (8, 12, 13, 14), APIs (15), UI (16), tests (all), live smoke (18); approvals and renewal (10, 11, 15).
- **Type consistency:** `claimGeneration`, `withClaim`, `appendTaskLog`, `writeTaskCheckpoint`, `AgentToolInterrupt`, `ToolResult`, `TaskExecutionOutcome` and `createWriteArtifactTool` are defined once and reused.
- **Review Focus tests:** Task 8 (fencing), Task 11 (crash-after-write / idempotent artifact), Task 10 (expired grant renewal), Task 15 (non-tool gate), Task 5 (path attacks).
- **Deliberate omission:** the final task result is the last non-empty step output; multi-output composition is left to the builder and noted in the spec §17.
