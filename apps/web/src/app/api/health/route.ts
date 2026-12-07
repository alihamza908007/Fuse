import { HealthStatusSchema } from "@fuse/contracts";
import { buildHealthStatus } from "../../../lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const status = HealthStatusSchema.parse(await buildHealthStatus());
  return Response.json(status, { status: status.status === "ok" ? 200 : 503 });
}
