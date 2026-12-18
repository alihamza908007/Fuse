export const ACTIVE_RUN_STALE_MS = 90_000;

/** A conversation is active when its latest run is queued or a live running run. */
export function isRunActive(
  run: { status: string; heartbeatAt: Date | null } | undefined,
  now = Date.now()
): boolean {
  if (!run) return false;
  if (run.status === "QUEUED") return true;
  if (run.status !== "RUNNING") return false;
  return run.heartbeatAt !== null && now - run.heartbeatAt.getTime() <= ACTIVE_RUN_STALE_MS;
}
