import { PrismaClient } from "@prisma/client";
import { redact } from "@fuse/config";
import { db } from "./client";

export async function checkDatabase(
  client: Pick<PrismaClient, "$queryRaw"> = db
): Promise<{ status: "ok" | "error"; latencyMs: number | null; message?: string }> {
  const startedAt = Date.now();
  try {
    await client.$queryRaw`SELECT 1`;
    return { status: "ok", latencyMs: Date.now() - startedAt };
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error));
    return { status: "error", latencyMs: null, message: `Database unavailable: ${reason}` };
  }
}
