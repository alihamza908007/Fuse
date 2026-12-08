import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let emitting = false;
      let lastSequence = 0;
      let snapshotSent = false;
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try { controller.close(); } catch { /* client disconnected */ }
      };
      request.signal.addEventListener("abort", finish, { once: true });
      const emit = async () => {
        if (closed || emitting) return;
        emitting = true;
        try {
          for (let batch = 0; batch < 25; batch += 1) {
            const events = await db.agentRunEvent.findMany({
              where: { runId: id, sequence: { gt: lastSequence } },
              orderBy: { sequence: "asc" },
              take: 200
            });
            if (closed) return;
            for (const event of events) {
              lastSequence = event.sequence;
              send(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
            }
            if (events.length < 200) break;
          }

          const run = await db.agentRun.findUnique({
            where: { id },
            select: {
              status: true,
              error: true,
              conversation: {
                select: {
                  messages: {
                    where: { regenerationChildren: { none: {} } },
                    orderBy: { createdAt: "asc" }
                  }
                }
              }
            }
          });
          if (closed) return;
          if (!run) {
            send(`event: error\ndata: ${JSON.stringify({ error: "Run not found." })}\n\n`);
            finish();
            return;
          }
          const terminal = TERMINAL.has(run.status);
          if (!snapshotSent || terminal) {
            snapshotSent = true;
            const state = {
              id,
              status: run.status.toLowerCase(),
              error: run.error,
              messages: run.conversation.messages
            };
            send(`event: update\ndata: ${JSON.stringify(state)}\n\n`);
          }
          if (terminal) finish();
        } catch {
          if (!closed) {
            send(`event: error\ndata: ${JSON.stringify({ error: "Unable to read run status." })}\n\n`);
            finish();
          }
        } finally {
          emitting = false;
        }
      };
      void emit();
      timer = setInterval(() => { if (!closed) void emit(); }, 700);
    },
    cancel() { if (timer) clearInterval(timer); }
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
