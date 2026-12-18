import { db } from "@fuse/database";

export interface SkillUsageRowInput {
  skillId: string;
  runId: string;
  taskId?: string;
  matchedBy?: "AUTO" | "MANUAL";
  outcome?: "UNKNOWN" | "COMPLETED" | "FAILED" | "CANCELLED";
  durationMs?: number;
}

export async function recordSkillUsage(rows: SkillUsageRowInput[]): Promise<void> {
  for (const row of rows) {
    const matchedBy = row.matchedBy ?? "AUTO";
    const outcome = row.outcome ?? "UNKNOWN";
    await db.skillUsage
      .upsert({
        where: { skillId_runId: { skillId: row.skillId, runId: row.runId } },
        update: {
          taskId: row.taskId ?? null,
          matchedBy,
          outcome,
          durationMs: row.durationMs ?? null
        },
        create: {
          skillId: row.skillId,
          runId: row.runId,
          taskId: row.taskId ?? null,
          matchedBy,
          outcome,
          durationMs: row.durationMs ?? null
        }
      })
      .catch(() => undefined);
  }
}
