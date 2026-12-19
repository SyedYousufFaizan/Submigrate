// Follow a run's events.jsonl while another process writes it (the Studio server for runs it did not start, the TUI's attach).
import { Buffer } from "node:buffer";
import fs from "node:fs";
import { RunEvent } from "@submigrate/schemas";

export interface TailEventsOptions {
  /** First seq to yield (default 1). */
  fromSeq?: number;
  /** The last seq the reader already has, e.g. an SSE Last-Event-ID: start right after it. Wins over fromSeq. */
  afterSeq?: number;
  /** How often to look for new lines, in ms (default 500). */
  pollMs?: number;
  /** Stop following: the iterator ends at its next wake-up. */
  signal: AbortSignal;
}

/** Resolves after ms, or early when the signal aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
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
 * Yield every valid event with seq >= fromSeq (or > afterSeq), then keep watching the file (every pollMs) for new lines,
 * until the signal aborts. Reads only the bytes added since the last look and only parses complete lines, so a line that
 * is still being written is picked up once its newline arrives. A missing file counts as empty; a file that shrank
 * (replaced or truncated) is read again from the start, and events already yielded are skipped. Each seq is yielded once.
 */
export async function* tailEvents(file: string, opts: TailEventsOptions): AsyncGenerator<RunEvent> {
  const { signal } = opts;
  const pollMs = opts.pollMs ?? 500;
  let offset = 0;
  let last = opts.afterSeq !== undefined ? opts.afterSeq : (opts.fromSeq ?? 1) - 1;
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
    await wait(pollMs, signal);
  }
}
