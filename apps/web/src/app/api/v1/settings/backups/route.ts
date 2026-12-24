import { listSystemBackups } from "@fuse/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await listSystemBackups());
  } catch {
    return Response.json(
      { error: { code: "BACKUP_UNAVAILABLE", message: "Backups are temporarily unavailable." } },
      { status: 503 }
    );
  }
}
