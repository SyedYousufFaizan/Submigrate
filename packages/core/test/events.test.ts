import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { RunEvent, type RunEvent as RunEventT } from "@submigrate/schemas";
import { EventBus, readEvents } from "../src/events";

const base = "/private/tmp/claude-501/s/117007315666/scratchpad/A1/events";

async function freshFile(name: string): Promise<string> {
  await fs.promises.mkdir(base, { recursive: true });
  const f = path.join(base, name + "-" + Date.now() + "-" + Math.random().toString(36).slice(2) + ".jsonl");
  await fs.promises.rm(f, { force: true });
  return f;
}

test("emit assigns increasing seq and writes one valid JSON line each", async () => {
  const f = await freshFile("seq");
  const bus = await EventBus.open(f, "r1");
  const seen: RunEventT[] = [];
  const off = bus.subscribe((e) => seen.push(e));
  const a = await bus.emit({ type: "log", payload: { level: "info", message: "one" } });
  const b = await bus.emit({ type: "stage_started", payload: { stage: "pack" } });
  expect(a.seq).toBe(1);
  expect(b.seq).toBe(2);
  expect(a.v).toBe(1);
  expect(a.runId).toBe("r1");
  expect(Number.isNaN(Date.parse(a.ts))).toBe(false);
  expect(seen.map((e) => e.seq)).toEqual([1, 2]);
  off();
  await bus.emit({ type: "log", payload: { level: "warn", message: "three" } });
  expect(seen.length).toBe(2);
  const lines = (await fs.promises.readFile(f, "utf8")).trim().split("\n");
  expect(lines.length).toBe(3);
  for (const l of lines) expect(RunEvent.safeParse(JSON.parse(l)).success).toBe(true);
});

test("concurrent emits keep seq order equal to file order", async () => {
  const f = await freshFile("concurrent");
  const bus = await EventBus.open(f, "r2");
  const all = await Promise.all(
    Array.from({ length: 50 }, (_, i) => bus.emit({ type: "log", payload: { level: "info", message: "m" + i } })),
  );
  expect(all.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  const read = await readEvents(f);
  expect(read.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  expect(read.map((e) => (e.type === "log" ? e.payload.message : ""))).toEqual(Array.from({ length: 50 }, (_, i) => "m" + i));
});

test("reopen continues seq; readAll filters and skips malformed lines", async () => {
  const f = await freshFile("reopen");
  const bus = await EventBus.open(f, "r3");
  await bus.emit({ type: "log", payload: { level: "info", message: "a" } });
  await bus.emit({ type: "log", payload: { level: "info", message: "b" } });
  await fs.promises.appendFile(f, "not json\n{\"v\":1,\"seq\":99}\n\n");
  const again = await EventBus.open(f, "r3");
  const c = await again.emit({ type: "log", payload: { level: "info", message: "c" } });
  expect(c.seq).toBe(3);
  expect((await again.readAll()).map((e) => e.seq)).toEqual([1, 2, 3]);
  expect((await again.readAll(2)).map((e) => e.seq)).toEqual([2, 3]);
});

test("invalid payload rejects and does not consume a seq", async () => {
  const f = await freshFile("invalid");
  const bus = await EventBus.open(f, "r4");
  // @ts-expect-error deliberately wrong payload
  await expect(bus.emit({ type: "stage_started", payload: { stage: "nope" } })).rejects.toThrow();
  const ok = await bus.emit({ type: "stage_started", payload: { stage: "lift" } });
  expect(ok.seq).toBe(1);
});

test("missing file reads as empty", async () => {
  expect(await readEvents(path.join(base, "does-not-exist.jsonl"))).toEqual([]);
});
