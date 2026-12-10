import * as z from "zod";
import { db, recordAuditEvent } from "@fuse/database";
import { loadEnv } from "@fuse/config";
import { MemoryDreamInputSchema } from "@fuse/memory";
import { isSameOriginMutation } from "../../../../../lib/local-origin";
import { executeManualMemoryDream } from "../../../../../lib/memory-dream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({
  windowStart: z.iso.datetime({ offset: true }),
  windowEnd: z.iso.datetime({ offset: true })
}).strict();

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function runSummary(run: {
  id: string;
  status: string;
  trigger: string;
  windowStart: Date;
  windowEnd: Date;
  summary: string | null;
  statistics: unknown;
  error: string | null;
  rollbackManifest: unknown;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}) {
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    windowStart: run.windowStart,
    windowEnd: run.windowEnd,
    summary: run.summary,
    statistics: run.statistics,
    error: run.error,
    rollbackStatus: typeof run.rollbackManifest === "object" && run.rollbackManifest !== null && "status" in run.rollbackManifest ? (run.rollbackManifest as { status: unknown }).status : null,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    completedAt: run.completedAt
  };
}

export async function GET(request: Request) {
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return Response.json({ error: { code: "INVALID_QUERY", message: "Run history limit must be between 1 and 50." } }, { status: 422 });
  const runs = await db.dreamRun.findMany({
    orderBy: { createdAt: "desc" },
    take: parsed.data.limit,
    include: { _count: { select: { proposals: true, conflicts: true, versions: true } } }
  });
  return Response.json(runs.map((run) => ({
    ...runSummary(run),
    proposalCount: run._count.proposals,
    conflictCount: run._count.conflicts,
    versionCount: run._count.versions
  })));
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: { code: "CROSS_ORIGIN", message: "Cross-origin request denied." } }, { status: 403 });
  const body = Input.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: { code: "INVALID_DREAM_WINDOW", message: "Provide valid windowStart and windowEnd timestamps." } }, { status: 422 });

  const windowStart = new Date(body.data.windowStart);
  const windowEnd = new Date(body.data.windowEnd);
  const validatedWindow = MemoryDreamInputSchema.safeParse({ dreamRunId: "validation", root: "/memory", windowStart, windowEnd });
  if (!validatedWindow.success) return Response.json({ error: { code: "INVALID_DREAM_WINDOW", message: "The selected window must be valid and no longer than 31 days." } }, { status: 422 });
  const activeKey = `manual:${windowStart.toISOString()}:${windowEnd.toISOString()}`;
  const existing = await db.dreamRun.findUnique({ where: { activeKey } });
  if (existing) return Response.json({ run: runSummary(existing), reused: true }, { status: 202 });
  const activeRun = await db.dreamRun.findFirst({ where: { status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
  if (activeRun) return Response.json({ error: { code: "DREAM_RUN_ACTIVE", message: "A dream run is already in progress. Wait for it to finish or inspect it first." } }, { status: 409 });

  let run;
  try {
    run = await db.dreamRun.create({ data: { activeKey, trigger: "MANUAL", windowStart, windowEnd } });
  } catch (error) {
    if (!isUniqueConstraintError(error)) return Response.json({ error: { code: "DREAM_RUN_CREATE_FAILED", message: "Could not start a memory dream." } }, { status: 503 });
    const winner = await db.dreamRun.findUnique({ where: { activeKey } });
    if (winner) return Response.json({ run: runSummary(winner), reused: true }, { status: 202 });
    return Response.json({ error: { code: "DREAM_RUN_CREATE_FAILED", message: "Could not start a memory dream." } }, { status: 503 });
  }

  await recordAuditEvent({
    actor: "user",
    action: "memory_dream_started",
    targetType: "dream_run",
    targetId: run.id,
    metadata: { windowStart: windowStart.toISOString(), windowEnd: windowEnd.toISOString() }
  }).catch(() => undefined);

  try {
    await executeManualMemoryDream({ dreamRunId: run.id, root: loadEnv().FUSE_MEMORY_DIR, windowStart, windowEnd });
    const completed = await db.dreamRun.findUniqueOrThrow({ where: { id: run.id } });
    return Response.json({ run: runSummary(completed) }, { status: 201 });
  } catch {
    const failed = await db.dreamRun.findUnique({ where: { id: run.id } });
    return Response.json({
      error: { code: "DREAM_RUN_FAILED", message: "Memory dreaming failed. The run was recorded for inspection." },
      ...(failed ? { run: runSummary(failed) } : {})
    }, { status: 503 });
  }
}
