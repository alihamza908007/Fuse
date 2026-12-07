import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { v4 as uuidv4 } from "uuid";
import { createLogger } from "@fuse/observability";
import { z } from "zod";

const logger = createLogger("checkpoint");

const MEMORY_DIR = path.join(os.homedir(), "Desktop", "Fuse-Memory");

const CHECKPOINTS_DIR = path.join(MEMORY_DIR, "checkpoints");

const CheckpointSchema = z.object({
  taskId: z.string(),
  status: z.string(),
  data: z.record(z.unknown()).optional(),
  createdAt: z.string(),
});

export interface Checkpoint {
  taskId: string;
  status: string;
  data?: Record<string, unknown>;
  createdAt: string;
}

export function ensureCheckpointsDir() {
  if (!fs.existsSync(CHECKPOINTS_DIR)) {
    fs.mkdirSync(CHECKPOINTS_DIR, { recursive: true });
  }
}

export function setCheckpoint(taskId: string, data: Partial<Checkpoint> = {}): Checkpoint {
  ensureCheckpointsDir();
  const checkpoint: Checkpoint = {
    taskId,
    status: data.status || "running",
    data: data.data,
    createdAt: new Date().toISOString(),
  };

  const filePath = path.join(CHECKPOINTS_DIR, `${taskId}.md`);
  fs.writeFileSync(filePath, JSON.stringify(checkpoint, null, 2) as string);

  logger.info(`Checkpoint saved for task ${taskId}`, { filePath });
  return checkpoint;
}

export function getCheckpoint(taskId: string): Checkpoint | null {
  const filePath = path.join(CHECKPOINTS_DIR, `${taskId}.md`);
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
  const files = fs.readdirSync(CHECKPOINTS_DIR);
  const checkpoints: Checkpoint[] = [];

  for (const file of files) {
    if (!file.endsWith(".md")) continue;
    const filePath = path.join(CHECKPOINTS_DIR, file);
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