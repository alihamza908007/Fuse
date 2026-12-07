import * as fs from "node:fs";
import * as path from "node:path";
import { createLogger } from "@fuse/observability";
import { loadEnv } from "@fuse/config";

const logger = createLogger("cancel");

function checkpointsDir(): string { return path.join(loadEnv().FUSE_MEMORY_DIR, "checkpoints"); }
function assertTaskId(taskId: string): void { if (!/^[A-Za-z0-9_-]{1,120}$/.test(taskId)) throw new Error("Invalid task ID."); }

export interface CancelRecord {
  taskId: string;
  cancelledAt: string;
}

export interface ResumeRecord {
  taskId: string;
  resumedAt: string;
}

export function ensureCheckpointsDir() {
  fs.mkdirSync(checkpointsDir(), { recursive: true });
}

export function cancelTask(taskId: string): CancelRecord {
  assertTaskId(taskId);
  const cancelledAt = new Date().toISOString();

  const cancelRecord: CancelRecord = {
    taskId,
    cancelledAt,
  };

  ensureCheckpointsDir();
  const filePath = path.join(checkpointsDir(), `${taskId}.cancel`);
  fs.writeFileSync(filePath, JSON.stringify(cancelRecord, null, 2));

  logger.info(`Task ${taskId} cancelled`, { cancelledAt });
  return cancelRecord;
}

export function isTaskCancelled(taskId: string): boolean {
  assertTaskId(taskId);
  const cancelFile = path.join(checkpointsDir(), `${taskId}.cancel`);
  return fs.existsSync(cancelFile);
}

export function resumeTask(taskId: string): { resumed: boolean; resumeRecord: ResumeRecord | null } {
  assertTaskId(taskId);
  if (!isTaskCancelled(taskId)) {
    logger.info(`Task ${taskId} is not cancelled, cannot resume`);
    return { resumed: false, resumeRecord: null };
  }

  const cancelFile = path.join(checkpointsDir(), `${taskId}.cancel`);
  if (fs.existsSync(cancelFile)) {
    fs.unlinkSync(cancelFile);
  }

  const resumeRecord: ResumeRecord = {
    taskId,
    resumedAt: new Date().toISOString(),
  };

  logger.info(`Task ${taskId} resumed`, { resumedAt: resumeRecord.resumedAt });
  return { resumed: true, resumeRecord };
}
