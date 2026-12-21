import { buildApprovedRoots } from "../../../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await buildApprovedRoots());
  } catch {
    return Response.json(
      { error: { code: "SETTINGS_UNAVAILABLE", message: "Settings are temporarily unavailable." } },
      { status: 503 }
    );
  }
}
