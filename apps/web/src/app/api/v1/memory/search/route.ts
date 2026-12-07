import { z } from "zod";
import { searchMemory } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const Input = z.object({ query: z.string().trim().min(1).max(2_000), limit: z.number().int().min(1).max(30).optional(), tokenBudget: z.number().int().min(100).max(8_000).optional() });

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const input = Input.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: { code: "INVALID_QUERY", message: "Provide a search query between 1 and 2,000 characters." } }, { status: 422 });
  try { return Response.json(await searchMemory(input.data.query, input.data)); }
  catch (error) { return Response.json({ error: { code: "MEMORY_SEARCH_FAILED", message: error instanceof Error ? error.message : "Memory search failed." } }, { status: 503 }); }
}
