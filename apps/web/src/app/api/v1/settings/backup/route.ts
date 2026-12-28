import { z } from "zod";
import { recordAuditEvent } from "@fuse/database";
import { BackupError, createSystemBackup } from "@fuse/backup";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z
  .object({
    includeWorkspace: z.boolean().optional()
  })
  .strict();

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const parsed = Input.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return Response.json(
      { error: { code: "INVALID_BACKUP", message: "Provide a valid backup request." } },
      { status: 422 }
    );
  }

  try {
    const summary = await createSystemBackup({ includeWorkspace: parsed.data.includeWorkspace ?? false });
    await recordAuditEvent({
      actor: "user",
      action: "settings_backup_created",
      targetType: "system_backup",
      targetId: summary.id,
      metadata: {
        includeWorkspace: summary.includeWorkspace,
        fileCount: summary.fileCount,
        totalBytes: summary.totalBytes,
        latestMigration: summary.latestMigration
      }
    }).catch(() => undefined);
    return Response.json(summary, { status: 201 });
  } catch (error) {
    if (error instanceof BackupError && (error.code === "BACKUP_INVALID" || error.code === "BACKUP_PATH_UNSAFE")) {
      return Response.json(
        { error: { code: "INVALID_BACKUP", message: "The backup could not be created safely." } },
        { status: 422 }
      );
    }
    return Response.json(
      { error: { code: "BACKUP_FAILED", message: "Could not create a system backup." } },
      { status: 503 }
    );
  }
}
