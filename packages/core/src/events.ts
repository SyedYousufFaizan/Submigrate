// Append-only event log (SPEC §8.10). One RunEvent per line in events.jsonl.
import fs from "node:fs";
import { RunEvent, type EventInput } from "@submigrate/schemas";

export type EventListener = (e: RunEvent) => void;

export class EventBus {
  readonly file: string;
  readonly runId: string;
  private lastSeq: number;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<EventListener>();

  private constructor(file: string, runId: string, lastSeq: number) {
    this.file = file;
    this.runId = runId;
    this.lastSeq = lastSeq;
  }

  /** Open (or create lazily) an event log. Reads the existing file to continue the seq. */
  static async open(file: string, runId: string): Promise<EventBus> {
    const existing = await readEvents(file);
    let last = 0;
    for (const e of existing) if (e.seq > last) last = e.seq;
    return new EventBus(file, runId, last);
  }

  /** Highest seq written so far (0 when empty). */
  get seq(): number {
    return this.lastSeq;
  }

  /** Add envelope fields, validate, append one line, then notify subscribers. Emits are serialized. */
  emit(input: EventInput): Promise<RunEvent> {
    const job = this.chain.then(async () => {
      const candidate = {
        v: 1 as const,
        seq: this.lastSeq + 1,
        ts: new Date().toISOString(),
        runId: this.runId,
        type: input.type,
        payload: input.payload,
      };
      const parsed = RunEvent.safeParse(candidate);
      if (!parsed.success) {
        throw new Error("invalid event '" + input.type + "': " + parsed.error.message);
      }
      const event = parsed.data;
      await fs.promises.appendFile(this.file, JSON.stringify(event) + "\n", "utf8");
      this.lastSeq = event.seq;
      for (const fn of [...this.listeners]) {
        try {
          fn(event);
        } catch {
          // a broken subscriber must never break the pipeline
        }
      }
      return event;
    });
    // keep the chain alive even when one emit fails
    this.chain = job.catch(() => undefined);
    return job;
  }

  subscribe(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Wait for every pending emit to finish. */
  async flush(): Promise<void> {
    await this.chain;
  }

  /** All valid events with seq >= fromSeq, in file order. Malformed lines are skipped. */
  async readAll(fromSeq = 1): Promise<RunEvent[]> {
    await this.chain;
    return (await readEvents(this.file)).filter((e) => e.seq >= fromSeq);
  }
}

/** Read an events.jsonl file; missing file → []; malformed or invalid lines are skipped. */
export async function readEvents(file: string): Promise<RunEvent[]> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: RunEvent[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(t);
    } catch {
      continue;
    }
    const r = RunEvent.safeParse(raw);
    if (r.success) out.push(r.data);
  }
  return out;
}
