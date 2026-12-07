import * as fs from "node:fs";
import * as path from "node:path";
import { createLogger } from "@fuse/observability";
import * as z from "zod";
import { loadEnv } from "@fuse/config";

const logger = createLogger("checkpoint");

function checkpointsDir(): string { return path.join(loadEnv().FUSE_MEMORY_DIR, "checkpoints"); }
function checkpointPath(taskId: string): string {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(taskId)) throw new Error("Invalid task ID.");
  return path.join(checkpointsDir(), `${taskId}.json`);
}

const CheckpointSchema = z.object({
  taskId: z.string(),
  status: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
});

export interface Checkpoint {
  taskId: string;
  status: string;
  data?: Record<string, unknown>;
  createdAt: string;
}

export function ensureCheckpointsDir() {
  fs.mkdirSync(checkpointsDir(), { recursive: true });
}

export function setCheckpoint(taskId: string, data: Partial<Checkpoint> | string = {}): Checkpoint {
  ensureCheckpointsDir();
  const details = typeof data === "string" ? { status: "completed", data: { output: data } } : data;
  const checkpoint: Checkpoint = {
    taskId,
    status: details.status || "running",
    data: details.data,
    createdAt: new Date().toISOString(),
  };

  const filePath = checkpointPath(taskId);
  const temporaryPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryPath, JSON.stringify(checkpoint, null, 2));
  fs.renameSync(temporaryPath, filePath);

  logger.info(`Checkpoint saved for task ${taskId}`, { filePath });
  return checkpoint;
}

export function getCheckpoint(taskId: string): Checkpoint | null {
  const filePath = checkpointPath(taskId);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const raw = fs.readFileSync(filePath, "utf-8");
  const parsed = CheckpointSchema.parse(JSON.parse(raw));
  logger.info(`Checkpoint retrieved for task ${taskId}`);
  return parsed;
}

export function listCheckpoints(): Checkpoint[] {
  ensureCheckpointsDir();
  const directory = checkpointsDir();
  const files = fs.readdirSync(directory);
  const checkpoints: Checkpoint[] = [];

  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const filePath = path.join(directory, file);
    const raw = fs.readFileSync(filePath, "utf-8");
    try {
      const parsed = CheckpointSchema.parse(JSON.parse(raw));
      checkpoints.push(parsed);
    } catch {
      // skip malformed files
    }
  }

  return checkpoints;
}
