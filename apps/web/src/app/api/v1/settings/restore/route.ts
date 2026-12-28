import { z } from "zod";
import { recordAuditEvent } from "@fuse/database";
import {
  BackupError,
  assertSystemRestoreTargetAvailable,
  inspectSystemBackup,
  restoreSystemDatabase,
  restoreSystemFiles,
  rollbackSystemFiles,
  verifySystemBackup,
  type RestoreFilesResult
} from "@fuse/backup";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BACKUP_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

const Input = z
  .object({
    backupId: z
      .string()
      .min(1)
      .max(120)
      .regex(BACKUP_ID_PATTERN)
      .refine((value) => value !== "." && value !== ".."),
    confirmation: z.literal("RESTORE"),
    restoreWorkspace: z.boolean().optional(),
    restoreDatabase: z.boolean().optional(),
    switchConnection: z.boolean().optional()
  })
  .strict();

function restoreErrorResponse(error: unknown): Response {
  if (error instanceof BackupError) {
    switch (error.code) {
      case "BACKUP_NOT_FOUND":
        return Response.json(
          { error: { code: "BACKUP_NOT_FOUND", message: "Backup was not found." } },
          { status: 404 }
        );
      case "BACKUP_INCOMPATIBLE":
        return Response.json(
          { error: { code: "BACKUP_INCOMPATIBLE", message: "Backup migration is not compatible with this database." } },
          { status: 409 }
        );
      case "BACKUP_HASH_MISMATCH":
        return Response.json(
          { error: { code: "BACKUP_HASH_MISMATCH", message: "The backup failed integrity verification." } },
          { status: 409 }
        );
      case "RESTORE_TARGET_EXISTS":
        return Response.json(
          { error: { code: "RESTORE_TARGET_EXISTS", message: "The restore database already exists." } },
          { status: 409 }
        );
      case "BACKUP_INVALID":
      case "BACKUP_PATH_UNSAFE":
        return Response.json(
          { error: { code: "INVALID_RESTORE", message: "The backup cannot be restored safely." } },
          { status: 422 }
        );
      default:
        return Response.json(
          { error: { code: "RESTORE_FAILED", message: "Could not restore from the backup." } },
          { status: 503 }
        );
    }
  }
  return Response.json(
    { error: { code: "RESTORE_FAILED", message: "Could not restore from the backup." } },
    { status: 503 }
  );
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return Response.json(
      { error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } },
      { status: 403 }
    );
  }

  const parsed = Input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: { code: "INVALID_RESTORE", message: "Provide a backup id and type RESTORE to confirm." } },
      { status: 422 }
    );
  }
  const restoreWorkspace = parsed.data.restoreWorkspace ?? false;
  const restoreDatabase = parsed.data.restoreDatabase ?? false;
  const switchConnection = parsed.data.switchConnection ?? false;
  if (switchConnection && !restoreDatabase) {
    return Response.json(
      { error: { code: "INVALID_RESTORE", message: "Connection switching requires a database restore." } },
      { status: 422 }
    );
  }

  try {
    const summary = await inspectSystemBackup(parsed.data.backupId);
    await verifySystemBackup(parsed.data.backupId);
    if (restoreWorkspace && !summary.includeWorkspace) {
      return Response.json(
        { error: { code: "INVALID_RESTORE", message: "This backup does not include workspace files." } },
        { status: 422 }
      );
    }

    if (restoreDatabase) {
      await assertSystemRestoreTargetAvailable();
    }
    const files: RestoreFilesResult = await restoreSystemFiles(parsed.data.backupId, { restoreWorkspace });
    let restoredDatabase = false;
    let switchedDatabase = false;
    let restartRequired = false;
    if (restoreDatabase) {
      try {
        const database = await restoreSystemDatabase(parsed.data.backupId, { switchConnection });
        restoredDatabase = true;
        switchedDatabase = database.switched;
        restartRequired = database.restartRequired;
      } catch (error) {
        let rollbackSucceeded = false;
        try {
          await rollbackSystemFiles(files, { restoreWorkspace });
          rollbackSucceeded = true;
        } catch {
          // Retained pre-restore siblings remain on disk if rollback fails.
        }
        await recordAuditEvent({
          actor: "user",
          action: "settings_backup_restore_failed",
          targetType: "system_backup",
          targetId: parsed.data.backupId,
          metadata: {
            restoreWorkspace,
            restoreDatabase,
            errorCode: error instanceof BackupError ? error.code : "RESTORE_FAILED",
            rollbackSucceeded,
            memoryPreRestorePath: rollbackSucceeded ? null : files.memoryPreRestorePath,
            workspacePreRestorePath: rollbackSucceeded ? null : files.workspacePreRestorePath
          }
        }).catch(() => undefined);
        throw error;
      }
    }

    await recordAuditEvent({
      actor: "user",
      action: "settings_backup_restored",
      targetType: "system_backup",
      targetId: parsed.data.backupId,
      metadata: {
        restoreWorkspace,
        restoreDatabase,
        switchedDatabase,
        memoryPreRestorePath: files.memoryPreRestorePath,
        workspacePreRestorePath: files.workspacePreRestorePath
      }
    }).catch(() => undefined);

    return Response.json({
      ok: true,
      backupId: parsed.data.backupId,
      restoredMemory: true,
      restoredWorkspace: restoreWorkspace,
      restoredDatabase,
      switchedDatabase,
      restartRequired,
      preRestorePaths: {
        memory: files.memoryPreRestorePath,
        workspace: files.workspacePreRestorePath
      }
    });
  } catch (error) {
    return restoreErrorResponse(error);
  }
}
