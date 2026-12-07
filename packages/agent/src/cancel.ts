import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { v4 as uuidv4 } from "uuid";
import { createLogger } from "@fuse/observability";

const logger = createLogger("cancel");

const MEMORY_DIR = path.join(os.homedir(), "Desktop", "Fuse-Memory");
const CHECKPOINTS_DIR = path.join(MEMORY_DIR, "checkpoints");

export interface CancelRecord {
  taskId: string;
  cancelledAt: string;
}

export interface ResumeRecord {
  taskId: string;
  resumedAt: string;
}

export function ensureCheckpointsDir() {
}

export function cancelTask(taskId: string): CancelRecord {
  const cancelledAt = new Date().toISOString();

  const cancelRecord: CancelRecord = {
    taskId,
    cancelledAt,
  };

  ensureCheckpointsDir();
  const filePath = path.join(CHECKPOINTS_DIR, `${taskId}.cancel`);
  fs.writeFileSync(filePath, JSON.stringify(cancelRecord, null, 2));

  logger.info(`Task ${taskId} cancelled`, { cancelledAt });
  return cancelRecord;
}

export function isTaskCancelled(taskId: string): boolean {
  const cancelFile = path.join(CHECKPOINTS_DIR, `${taskId}.cancel`);
  return fs.existsSync(cancelFile);
}

export function resumeTask(taskId: string): { resumed: boolean; resumeRecord: ResumeRecord | null } {
  if (!isTaskCancelled(taskId)) {
    logger.info(`Task ${taskId} is not cancelled, cannot resume`);
    return { resumed: false, resumeRecord: null };
  }

  const cancelFile = path.join(CHECKPOINTS_DIR, `${taskId}.cancel`);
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