import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(request.url);
  const initialCursor = Number(url.searchParams.get("cursor") ?? "0");
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let emitting = false;
      let lastSequence = Number.isFinite(initialCursor) ? initialCursor : 0;
      let terminalSeen = false;
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* client disconnected */
        }
      };
      request.signal.addEventListener("abort", finish, { once: true });

      const emit = async () => {
        if (closed || emitting) return;
        emitting = true;
        try {
          for (let batch = 0; batch < 20; batch += 1) {
            const logs = await db.taskLog.findMany({
              where: { taskId: id, sequence: { gt: lastSequence } },
              orderBy: { sequence: "asc" },
              take: 200
            });
            if (closed) return;
            for (const log of logs) {
              lastSequence = log.sequence;
              const payload = typeof log.data === "object" && log.data !== null ? (log.data as Record<string, unknown>) : {};
              send(`id: ${log.sequence}\nevent: ${log.type}\ndata: ${JSON.stringify({ ...payload, level: log.level, message: log.message, stepId: log.stepId })}\n\n`);
            }
            if (logs.length < 200) break;
          }
          const task = await db.task.findUnique({ where: { id }, select: { status: true } });
          if (closed) return;
          if (!task) {
            send(`event: task.not_found\ndata: {}\n\n`);
            finish();
            return;
          }
          send(`event: task.status\ndata: ${JSON.stringify({ status: task.status })}\n\n`);
          if (TERMINAL.has(task.status)) {
            terminalSeen = true;
            finish();
          }
        } catch {
          send(`event: error\ndata: ${JSON.stringify({ message: "Task events are unavailable." })}\n\n`);
          finish();
        } finally {
          emitting = false;
          if (terminalSeen) finish();
        }
      };

      void emit();
      timer = setInterval(() => void emit(), 1_000);
    },
    cancel() {
      if (timer) clearInterval(timer);
    }
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    }
  });
}
