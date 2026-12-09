import * as z from "zod";
import { type Prisma } from "@fuse/database";
import type { AgentTool } from "@fuse/agent";
import { AgentToolInterrupt } from "@fuse/agent";
import { MAX_ARTIFACT_BYTES, normalizeRelativePath, sha256, writeArtifactFile } from "@fuse/artifacts";
import { withClaim } from "./claim";
import { findValidApproval, requestArtifactApproval } from "./approvals";

export const WriteArtifactInputSchema = z.object({
  path: z.string().min(1).max(500),
  content: z.string().max(MAX_ARTIFACT_BYTES),
  mimeType: z.string().min(1).max(120).optional()
});

export type WriteArtifactInput = z.infer<typeof WriteArtifactInputSchema>;

export function artifactIdempotencyKey(taskId: string, path: string, sha: string): string {
  return `task:${taskId}:artifact:${path}:${sha}`;
}

export interface WriteArtifactToolOptions {
  taskId: string;
  stepId: string | null;
  generation: number;
  workspaceRoot: string;
  retentionDays: number;
  approvalTtlHours: number;
}

/**
 * Creates the approval-gated `write_artifact` tool. A write without a valid
 * task-scoped approval interrupts the turn, recording a PENDING approval; the
 * task pauses and the user decides. Records are fenced by the claim generation,
 * and the artifact plus tool execution are idempotent by content hash.
 */
export function createWriteArtifactTool(options: WriteArtifactToolOptions): AgentTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "write_artifact",
        description:
          "Write a text artifact into this task's workspace. Requires the user's approval. Returns the path, size and SHA-256 checksum.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative path inside the task workspace, e.g. notes/result.md" },
            content: { type: "string", description: "UTF-8 text content, at most 1 MiB" },
            mimeType: { type: "string", description: "Optional MIME type, default text/plain" }
          },
          required: ["path", "content"]
        }
      }
    },
    schema: WriteArtifactInputSchema,
    async handler(rawInput) {
      const input = WriteArtifactInputSchema.parse(rawInput);
      const relativePath = normalizeRelativePath(input.path);
      if (Buffer.byteLength(input.content, "utf8") > MAX_ARTIFACT_BYTES) {
        throw new Error("Artifacts are limited to 1 MiB of content.");
      }

      const approval = await findValidApproval(options.taskId, "ARTIFACT_WRITE");
      if (!approval) {
        const requested = await requestArtifactApproval({
          taskId: options.taskId,
          stepId: options.stepId,
          requestedPaths: [relativePath],
          ttlHours: options.approvalTtlHours
        });
        throw new AgentToolInterrupt(requested.id, "Artifact write requires approval.");
      }

      const written = await writeArtifactFile({
        workspaceRoot: options.workspaceRoot,
        taskId: options.taskId,
        relativePath,
        content: input.content
      });
      const mimeType = input.mimeType ?? "text/plain";
      const digest = sha256(input.content);
      const expiresAt =
        options.retentionDays > 0 ? new Date(Date.now() + options.retentionDays * 86_400_000) : null;
      const idempotencyKey = artifactIdempotencyKey(options.taskId, relativePath, digest);

      await withClaim(options.taskId, options.generation, async (tx) => {
        await tx.artifact.upsert({
          where: { taskId_relativePath: { taskId: options.taskId, relativePath } },
          create: {
            taskId: options.taskId,
            relativePath,
            mimeType,
            size: written.size,
            sha256: digest,
            createdBy: "agent",
            expiresAt
          },
          update: { mimeType, size: written.size, sha256: digest, expiresAt, deletedAt: null }
        });
        await tx.toolExecution.upsert({
          where: { idempotencyKey },
          create: {
            taskId: options.taskId,
            toolName: "write_artifact",
            idempotencyKey,
            input: { path: relativePath, size: written.size, mimeType },
            output: { sha256: digest, relativePath },
            status: "COMPLETED",
            startedAt: new Date(),
            completedAt: new Date()
          },
          update: {}
        });
        await appendLogInTx(tx, options.taskId, {
          level: "info",
          type: "artifact.written",
          message: `Wrote ${relativePath} (${written.size} bytes).`,
          stepId: options.stepId,
          data: { path: relativePath, sha256: digest, size: written.size, created: written.created, idempotencyKey }
        });
      });

      return {
        value: { path: relativePath, size: written.size, sha256: digest, created: written.created },
        summary: `Wrote ${relativePath} (${written.size} bytes, sha256 ${digest.slice(0, 12)}…).`
      };
    }
  };
}

interface TxLogEntry {
  level: "info" | "warn" | "error";
  type: string;
  message: string;
  stepId: string | null;
  data?: Prisma.InputJsonValue;
}

async function appendLogInTx(tx: Prisma.TransactionClient, taskId: string, entry: TxLogEntry): Promise<void> {
  const updated = await tx.task.update({
    where: { id: taskId },
    data: { logSequence: { increment: 1 } },
    select: { logSequence: true }
  });
  await tx.taskLog.create({
    data: {
      taskId,
      sequence: updated.logSequence,
      stepId: entry.stepId,
      level: entry.level,
      type: entry.type,
      message: entry.message,
      data: entry.data
    }
  });
}
