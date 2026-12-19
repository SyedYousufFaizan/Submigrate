// Server-Sent Events plumbing (SPEC §16): id: <seq>, event: <type>, data: <RunEvent JSON>.
import type { RunEvent } from "@submigrate/schemas";

export interface SseMessage {
  id?: number;
  event: string;
  data: string;
}

export function eventMessage(e: RunEvent): SseMessage {
  return { id: e.seq, event: e.type, data: JSON.stringify(e) };
}

function format(m: SseMessage): string {
  let out = "";
  if (m.id !== undefined) out += "id: " + m.id + "\n";
  out += "event: " + m.event + "\n";
  for (const line of m.data.split("\n")) out += "data: " + line + "\n";
  return out + "\n";
}

/** Resolves after ms, or early when the signal aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Wrap an async message source in a text/event-stream response. The stream ends when the source ends,
 * when the client disconnects (request signal / stream cancel), or on a source error (sent as an "error" event).
 */
export function sseResponse(
  reqSignal: AbortSignal,
  produce: (signal: AbortSignal) => AsyncIterable<SseMessage>,
  heartbeatMs = 15_000,
): Response {
  const ac = new AbortController();
  const stop = (): void => ac.abort();
  if (reqSignal.aborted) stop();
  else reqSignal.addEventListener("abort", stop, { once: true });
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (s: string): void => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          // client already gone
        }
      };
      send("retry: 1000\n\n");
      timer = setInterval(() => send(": keep-alive\n\n"), heartbeatMs);
      void (async () => {
        try {
          for await (const m of produce(ac.signal)) {
            if (ac.signal.aborted) break;
            send(format(m));
          }
        } catch (err) {
          if (!ac.signal.aborted) send(format({ event: "stream_error", data: JSON.stringify({ message: err instanceof Error ? err.message : String(err) }) }));
        } finally {
          clearInterval(timer);
          reqSignal.removeEventListener("abort", stop);
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      })();
    },
    cancel() {
      clearInterval(timer);
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
