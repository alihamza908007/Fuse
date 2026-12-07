import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let emitting = false;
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
          const run = await db.agentRun.findUnique({ where: { id }, include: { conversation: { include: { messages: { orderBy: { createdAt: "asc" } } } } } });
          if (closed) return;
          if (!run) {
            controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: "Run not found." })}\n\n`));
            finish();
            return;
          }
          const state = { id: run.id, status: run.status.toLowerCase(), error: run.error, messages: run.conversation.messages };
          controller.enqueue(encoder.encode(`event: update\ndata: ${JSON.stringify(state)}\n\n`));
          if (["COMPLETED", "FAILED", "CANCELLED"].includes(run.status)) finish();
        } catch {
          if (!closed) {
            controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: "Unable to read run status." })}\n\n`));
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
