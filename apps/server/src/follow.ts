// Event sources for SSE: tail events.jsonl, follow an in-memory EventBus, or replay a finished log.
import fs from "node:fs";
import type { EventBus } from "@submigrate/core/events";
import { readEvents } from "@submigrate/core/events";
import { RunEvent } from "@submigrate/schemas";
import { eventMessage, sleep, type SseMessage } from "./sse";

/** Largest gap (ms of waiting) between two replayed events. */
export const REPLAY_MAX_GAP_MS = 2000;

/**
 * Yield every event with seq >= from, then keep watching the file (poll every pollMs) for new lines.
 * Reads only the bytes added since the last poll and only consumes complete lines.
 */
export async function* tailEvents(file: string, from: number, signal: AbortSignal, pollMs = 500): AsyncGenerator<RunEvent> {
  let offset = 0;
  let last = from - 1;
  while (!signal.aborted) {
    let size = 0;
    try {
      size = (await fs.promises.stat(file)).size;
    } catch {
      size = 0;
    }
    if (size < offset) offset = 0; // file was replaced or truncated: re-read; seq <= last are skipped below
    if (size > offset) {
      const fh = await fs.promises.open(file, "r");
      let buf: Buffer;
      try {
        buf = Buffer.alloc(size - offset);
        const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
        buf = buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
      const end = buf.lastIndexOf(0x0a);
      if (end >= 0) {
        offset += end + 1;
        for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
          const t = line.trim();
          if (!t) continue;
          let raw: unknown;
          try {
            raw = JSON.parse(t);
          } catch {
            continue;
          }
          const parsed = RunEvent.safeParse(raw);
          if (parsed.success && parsed.data.seq > last) {
            last = parsed.data.seq;
            yield parsed.data;
          }
        }
      }
    }
    await sleep(pollMs, signal);
  }
}

/** Yield past events (seq >= from) from the bus, then live ones as they are emitted. No duplicates, no gaps. */
export async function* followBus(bus: EventBus, from: number, signal: AbortSignal): AsyncGenerator<RunEvent> {
  const queue: RunEvent[] = [];
  let wake: (() => void) | undefined;
  const unsubscribe = bus.subscribe((e) => {
    queue.push(e);
    wake?.();
  });
  const onAbort = (): void => wake?.();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    let last = from - 1;
    for (const e of await bus.readAll(from)) {
      if (signal.aborted) return;
      last = e.seq;
      yield e;
    }
    while (!signal.aborted) {
      while (queue.length > 0) {
        const e = queue.shift()!;
        if (e.seq > last) {
          last = e.seq;
          yield e;
        }
      }
      if (signal.aborted) break;
      if (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      wake = undefined;
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", onAbort);
  }
}

/** Re-send a finished log with its original rhythm: gap ÷ speed, never waiting longer than 2 s. Ends with a replay_end message. */
export async function* replayEvents(file: string, from: number, speed: number, signal: AbortSignal): AsyncGenerator<SseMessage> {
  const events = await readEvents(file);
  let prev: number | undefined;
  let lastSeq = 0;
  for (const e of events) {
    if (e.seq < from) continue;
    const t = Date.parse(e.ts);
    if (prev !== undefined && Number.isFinite(t)) {
      await sleep(Math.min(Math.max(0, t - prev) / speed, REPLAY_MAX_GAP_MS), signal);
    }
    if (Number.isFinite(t)) prev = t;
    if (signal.aborted) return;
    lastSeq = e.seq;
    yield eventMessage(e);
  }
  yield { event: "replay_end", data: JSON.stringify({ lastSeq, speed }) };
}
