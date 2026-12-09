import * as z from "zod";
import { AgentToolInterrupt, type AgentTool } from "@fuse/agent";
import { db, Prisma } from "@fuse/database";
import { resolveInsideRoot } from "@fuse/config";
import { resolveArtifactPath, sha256, writeArtifactFile } from "@fuse/artifacts";
import { findValidApproval, requestArtifactApproval } from "./approvals";
import { appendTaskLogInTransaction } from "./log";
import { withClaim } from "./claim";

const ArtifactToolInput = z.object({
  path: z.string().min(1).max(500),
  content: z.string().max(1024 * 1024),
  mimeType: z.string().trim().min(1).max(200).optional()
});

export function artifactIdempotencyKey(taskId: string, artifactPath: string, digest: string): string {
  return `task:${taskId}:artifact:${artifactPath}:${digest}`;
}

export interface WriteArtifactToolOptions {
  taskId: string;
  stepId: string;
  generation: number;
  workspaceRoot: string;
  retentionDays: number;
  approvalTtlHours: number;
}

export function createWriteArtifactTool(options: WriteArtifactToolOptions): AgentTool {
  if (!Number.isInteger(options.retentionDays) || options.retentionDays < 0 || options.retentionDays > 3650) {
    throw new Error("Artifact retention days must be between 0 and 3650.");
  }
  if (!Number.isInteger(options.approvalTtlHours) || options.approvalTtlHours < 1 || options.approvalTtlHours > 720) {
    throw new Error("Approval TTL must be between 1 and 720 hours.");
  }

  return {
    definition: {
      type: "function",
      function: {
        name: "write_artifact",
        description: "Write a text artifact in this task's private workspace. Requires user approval before the first write.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative path inside the task workspace." },
            content: { type: "string", description: "Text content, at most 1 MiB." },
            mimeType: { type: "string", description: "Optional MIME type; defaults to text/plain." }
          },
          required: ["path", "content"],
          additionalProperties: false
        }
      }
    },
    schema: ArtifactToolInput,
    handler: async (rawInput) => {
      const input = ArtifactToolInput.parse(rawInput);
      if (Buffer.byteLength(input.content, "utf8") > 1024 * 1024) throw new Error("Artifact content exceeds the 1 MiB limit.");

      const configuredWorkspace = await resolveInsideRoot(options.workspaceRoot, "");
      const approvedRoot = await db.approvedRoot.findFirst({ where: { path: configuredWorkspace, mode: "ARTIFACT_WRITE" }, select: { id: true } });
      if (!approvedRoot) throw new Error("The artifact workspace is not set up.");

      await resolveArtifactPath(configuredWorkspace, options.taskId, input.path);
      const approval = await findValidApproval(options.taskId, "ARTIFACT_WRITE");
      const approvalPayload = approval ? z.object({ scope: z.literal("task-workspace"), directory: z.string() }).passthrough().safeParse(approval.payload) : null;
      if (!approval || !approvalPayload?.success || approvalPayload.data.directory !== options.taskId) {
        const pending = await requestArtifactApproval({
          taskId: options.taskId,
          stepId: options.stepId,
          requestedPaths: [input.path],
          ttlHours: options.approvalTtlHours,
          generation: options.generation
        });
        throw new AgentToolInterrupt(pending.id, "Artifact write requires approval.");
      }

      const digest = sha256(input.content);
      await withClaim(options.taskId, options.generation, async () => undefined);
      const written = await writeArtifactFile({ workspaceRoot: configuredWorkspace, taskId: options.taskId, relativePath: input.path, content: input.content });
      const idempotencyKey = artifactIdempotencyKey(options.taskId, input.path, digest);
      const createdAt = new Date();
      const expiresAt = options.retentionDays === 0 ? null : new Date(createdAt.getTime() + options.retentionDays * 24 * 60 * 60 * 1000);

      const artifact = await withClaim(options.taskId, options.generation, async (tx) => {
        const saved = await tx.artifact.upsert({
          where: { taskId_relativePath: { taskId: options.taskId, relativePath: input.path } },
          create: {
            taskId: options.taskId,
            relativePath: input.path,
            mimeType: input.mimeType ?? "text/plain",
            size: written.size,
            sha256: digest,
            createdBy: "agent",
            expiresAt
          },
          update: {
            mimeType: input.mimeType ?? "text/plain",
            size: written.size,
            sha256: digest,
            createdBy: "agent",
            expiresAt,
            deletedAt: null
          }
        });
        const output = { artifactId: saved.id, path: input.path, size: written.size, sha256: digest };
        await tx.toolExecution.upsert({
          where: { idempotencyKey },
          create: {
            taskId: options.taskId,
            toolName: "write_artifact",
            idempotencyKey,
            input: { path: input.path, mimeType: input.mimeType ?? "text/plain", sha256: digest } satisfies Prisma.InputJsonObject,
            output,
            status: "COMPLETED",
            startedAt: createdAt,
            completedAt: createdAt
          },
          update: { output, status: "COMPLETED", error: null, completedAt: createdAt }
        });
        await tx.auditEvent.create({ data: { actor: "agent", action: "artifact_written", targetType: "artifact", targetId: saved.id, metadata: { taskId: options.taskId, relativePath: input.path, size: written.size, sha256: digest } satisfies Prisma.InputJsonObject } });
        await appendTaskLogInTransaction(tx, options.taskId, {
          level: "info",
          type: "artifact.written",
          message: `Wrote artifact ${input.path}.`,
          stepId: options.stepId,
          data: { artifactId: saved.id, path: input.path, size: written.size, sha256: digest }
        });
        return saved;
      });

      return {
        value: { artifactId: artifact.id, path: input.path, size: written.size, sha256: digest },
        summary: `Wrote ${input.path} (${written.size} bytes).`
      };
    }
  };
}
