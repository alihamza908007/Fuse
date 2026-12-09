import { db } from "@fuse/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sse(event: string, data: unknown, id?: number): string {
  return `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(request.url);
  const cursorText = url.searchParams.get("after") ?? request.headers.get("last-event-id") ?? "0";
  let cursor = Number(cursorText);
  if (!Number.isInteger(cursor) || cursor < 0) return Response.json({ error: { code: "INVALID_CURSOR", message: "Event cursor must be a non-negative integer." } }, { status: 422 });
  const exists = await db.task.findUnique({ where: { id }, select: { id: true } });
  if (!exists) return Response.json({ error: { code: "TASK_NOT_FOUND", message: "Task not found." } }, { status: 404 });

  let terminate: () => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        request.signal.removeEventListener("abort", close);
        controller.close();
      };
      terminate = () => {
        closed = true;
        request.signal.removeEventListener("abort", close);
      };
      request.signal.addEventListener("abort", close, { once: true });
      const send = (event: string, data: unknown, sequence?: number) => {
        if (!closed) controller.enqueue(encoder.encode(sse(event, data, sequence)));
      };
      void (async () => {
        try {
          while (!closed) {
            const logs = await db.taskLog.findMany({ where: { taskId: id, sequence: { gt: cursor } }, orderBy: { sequence: "asc" }, take: 100 });
            for (const log of logs) {
              cursor = log.sequence;
              send("log", log, cursor);
            }
            const task = await db.task.findUnique({ where: { id }, select: { status: true, updatedAt: true, error: true, result: true } });
            if (!task) {
              send("error", { code: "TASK_NOT_FOUND" });
              close();
              return;
            }
            if (["COMPLETED", "FAILED", "CANCELLED"].includes(task.status)) {
              send("terminal", task);
              close();
              return;
            }
            if (logs.length === 0) await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        } catch (error) {
          send("error", { message: error instanceof Error ? error.message : "Task event stream failed." });
          close();
        }
      })();
    },
    cancel() {
      terminate();
    }
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
