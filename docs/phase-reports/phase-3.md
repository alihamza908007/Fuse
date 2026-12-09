# Phase 3 — Durable Tasks (in progress)

**Date:** 2026-12-08  
**Status:** Implementation is present in the working tree; automated tests and live smoke remain outstanding.

## Reconciled history

The Phase 3 plan and design were already on `main` at `db8d5b3`. The durable-task migration had also been applied to both local databases, but its source commit was only present on the local `phase-3-durable-tasks` branch. The migration file from that branch has the same SHA-256 checksum recorded by both databases (`bad462d2530293bd4d3fc4a19f18663b17d6d7e15e783c736e647c95e45d2fe9`). Its commit was cherry-picked onto `main` as `3ba82a9` (`feat(database): add durable task, artifact and approval schema`). No duplicate migration was created.

Both `fuse` and `fuse_test` reported the schema up to date after the reconciliation. The Prisma client was regenerated.

## Implementation started

The current working tree contains implementation for:

- Task, approval, artifact and queue contracts.
- pg-boss queue configuration and enqueue helpers.
- Agent runtime extension tools, result reporting and approval interrupts.
- Confined, atomic artifact writes and retention cleanup.
- Task state transitions, claim fencing, logs, checkpoints, planning, approval renewal, artifact tool and executor.
- Worker delivery/reconciliation and conversation run queueing.
- Task, approval, artifact and retention APIs, Task Center, chat task creation, and retention CLI.

These changes are not yet committed. The implementation plan's checkboxes remain unchecked because its specified test, commit, build, and live-smoke steps have not all been completed.

## Verification completed

- `pnpm typecheck` — passed for all workspace packages.
- `pnpm --filter @fuse/web typecheck` — passed.
- `git diff --check` — passed.
- The restored migration was confirmed to match both database migration records; Prisma reported both databases up to date.
- Earlier local inspection found the Fuse container healthy and `gpt-oss:20b` installed. A later Docker call failed because the Docker socket was no longer present, so no live task smoke was run and no model-role settings were changed.
- A dev log exposed pg-boss startup failing because the queues were created before their dead-letter destinations. Queue initialization now creates both DLQs first. The queue package typechecks; the worker has not yet been restarted against this fix.
- Docker recovered and the current Fuse database is reachable. It has no `PRIMARY` `ModelRole` row at this moment; no role was changed.

No unit, integration, or e2e tests were run in this pass. No end-to-end completion, crash recovery, pause/resume/cancel, or artifact approval behavior has been confirmed against the live worker.

## Remaining work

1. Re-establish Docker access, read the current `PRIMARY` role, and run the planned live smoke only if the existing setup can be restored exactly.
2. Add and run the plan's unit, integration, and e2e coverage, then resolve findings.
3. Run `pnpm build` and the full verification sequence from Task 18.
4. Update this report with actual test counts and smoke results, then commit the implementation and report in task-sized commits.

Known review areas from the design remain fencing under late aborts, artifact-write/checkpoint crash recovery, approval expiry and renewal, and clear rejection when the primary model lacks tool support.
