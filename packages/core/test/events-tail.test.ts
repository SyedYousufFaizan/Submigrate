import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RunEvent } from "@submigrate/schemas";
import { tailEvents } from "../src/events-tail";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function tmpFile(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sm-tail-"));
  dirs.push(d);
  return path.join(d, "events.jsonl");
}

const line = (seq: number, message = "m" + seq): string =>
  JSON.stringify({ v: 1, seq, ts: new Date(0).toISOString(), runId: "r", type: "log", payload: { level: "info", message } }) + "\n";

const TIMEOUT = Symbol("timeout");
/** The next event, or TIMEOUT when none arrives within ms (the pending next() keeps waiting). */
async function nextWithin(p: Promise<IteratorResult<RunEvent>>, ms: number): Promise<IteratorResult<RunEvent> | typeof TIMEOUT> {
  return Promise.race([p, new Promise<typeof TIMEOUT>((r) => setTimeout(() => r(TIMEOUT), ms))]);
}
const seqOf = (r: IteratorResult<RunEvent> | typeof TIMEOUT): number | string => (r === TIMEOUT ? "timeout" : r.done ? "done" : r.value.seq);

test("yields what is in the file, then picks up appended lines", async () => {
  const file = tmpFile();
  fs.writeFileSync(file, line(1) + line(2));
  const ac = new AbortController();
  const it = tailEvents(file, { signal: ac.signal, pollMs: 20 });
  expect(seqOf(await it.next())).toBe(1);
  expect(seqOf(await it.next())).toBe(2);
  const pending = it.next();
  expect(await nextWithin(pending, 80)).toBe(TIMEOUT);
  fs.appendFileSync(file, line(3) + line(4));
  expect(seqOf(await pending)).toBe(3);
  expect(seqOf(await it.next())).toBe(4);
  ac.abort();
  expect(seqOf(await it.next())).toBe("done");
});

test("a partial last line is not parsed until its newline arrives", async () => {
  const file = tmpFile();
  const third = line(3);
  fs.writeFileSync(file, line(1) + third.slice(0, 25));
  const ac = new AbortController();
  const it = tailEvents(file, { signal: ac.signal, pollMs: 20 });
  expect(seqOf(await it.next())).toBe(1);
  const pending = it.next();
  expect(await nextWithin(pending, 100)).toBe(TIMEOUT); // several polls see only half a line
  fs.appendFileSync(file, third.slice(25, 40));
  expect(await nextWithin(pending, 60)).toBe(TIMEOUT);
  fs.appendFileSync(file, third.slice(40));
  const got = await pending;
  expect(seqOf(got)).toBe(3);
  expect(!got.done && got.value.type === "log" ? got.value.payload.message : "").toBe("m3");
  ac.abort();
});

test("stops when the signal aborts, even while waiting for new lines", async () => {
  const file = tmpFile();
  fs.writeFileSync(file, line(1));
  const ac = new AbortController();
  const seen: number[] = [];
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 100);
  for await (const e of tailEvents(file, { signal: ac.signal, pollMs: 10_000 })) seen.push(e.seq);
  expect(seen).toEqual([1]);
  expect(Date.now() - t0).toBeLessThan(2000); // the 10 s poll wait ends at the abort
});

test("fromSeq and afterSeq (an SSE Last-Event-ID) skip what the reader already has", async () => {
  const file = tmpFile();
  fs.writeFileSync(file, line(1) + line(2) + line(3) + line(4));
  const collect = async (opts: { fromSeq?: number; afterSeq?: number }): Promise<number[]> => {
    const ac = new AbortController();
    const out: number[] = [];
    for await (const e of tailEvents(file, { ...opts, signal: ac.signal, pollMs: 10 })) {
      out.push(e.seq);
      if (e.seq === 4) ac.abort();
    }
    return out;
  };
  expect(await collect({})).toEqual([1, 2, 3, 4]);
  expect(await collect({ fromSeq: 3 })).toEqual([3, 4]);
  expect(await collect({ afterSeq: 2 })).toEqual([3, 4]);
  expect(await collect({ afterSeq: 1, fromSeq: 4 })).toEqual([2, 3, 4]); // afterSeq wins
});

test("a missing file counts as empty until it appears; bad lines are skipped; a replaced file is not replayed", async () => {
  const file = tmpFile();
  const ac = new AbortController();
  const it = tailEvents(file, { signal: ac.signal, pollMs: 20 });
  const pending = it.next();
  expect(await nextWithin(pending, 60)).toBe(TIMEOUT);
  fs.writeFileSync(file, "not json\n" + JSON.stringify({ seq: 9, type: "nope" }) + "\n" + line(1) + line(2));
  expect(seqOf(await pending)).toBe(1);
  expect(seqOf(await it.next())).toBe(2);
  fs.writeFileSync(file, line(1)); // shorter: re-read from the start, seq 1 was already yielded
  const after = it.next();
  expect(await nextWithin(after, 80)).toBe(TIMEOUT);
  fs.appendFileSync(file, line(2) + line(3));
  expect(seqOf(await after)).toBe(3);
  ac.abort();
});
