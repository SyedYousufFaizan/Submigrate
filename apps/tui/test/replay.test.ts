import { expect, test } from "bun:test";
import type { RunEvent } from "@submigrate/schemas";
import { gapDelay, parseSpeed, Replayer, speedLabel, type Clock } from "../src/replay";
import { TuiStore } from "../src/store";
import { at, logEvents, sampleEvents, SAMPLE_RUN_ID } from "./sample-run";

/** Time that only moves when the test says so. */
class FakeClock implements Clock {
  t = 0;
  private timers: { id: number; due: number; fn: () => void }[] = [];
  private next = 1;
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.push({ id, due: this.t + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== handle);
  }
  get pending(): number {
    return this.timers.length;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const due = this.timers.filter((x) => x.due <= end).sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.due;
      due.fn();
    }
    this.t = end;
  }
}

/** Events whose timestamps are at the given seconds. */
function eventsAt(seconds: number[]): RunEvent[] {
  return seconds.map((s, i) => ({ v: 1, seq: i + 1, ts: at(s), runId: SAMPLE_RUN_ID, type: "log", payload: { level: "info", message: "e" + i } })) as RunEvent[];
}

const fed = (store: TuiStore): number => store.getSnapshot().meta.eventCount;

test("gapDelay divides the recorded gap by the speed and caps it", () => {
  expect(gapDelay(at(0), at(1), 1, 2000)).toBe(1000);
  expect(gapDelay(at(0), at(4), 5, 2000)).toBe(800);
  expect(gapDelay(at(0), at(100), 20, 2000)).toBe(2000); // 5 s real time, capped at 2 s
  expect(gapDelay(at(0), at(3600), 1, 2000)).toBe(2000);
  expect(gapDelay(at(0), at(100), "instant", 2000)).toBe(0);
  expect(gapDelay(at(5), at(2), 1, 2000)).toBe(0); // out-of-order timestamps never wait
  expect(gapDelay("not a date", at(2), 1, 2000)).toBe(0);
});

test("parseSpeed accepts 1, 5, 20 and instant (also 5x) and nothing else", () => {
  expect(parseSpeed("1")).toBe(1);
  expect(parseSpeed("5")).toBe(5);
  expect(parseSpeed("20x")).toBe(20);
  expect(parseSpeed("instant")).toBe("instant");
  expect(parseSpeed("INSTANT")).toBe("instant");
  expect(parseSpeed("7")).toBeUndefined();
  expect(parseSpeed("fast")).toBeUndefined();
  expect(parseSpeed(undefined)).toBeUndefined();
  expect(speedLabel(5)).toBe("5×");
  expect(speedLabel("instant")).toBe("instant");
});

test("1× replay feeds the first event at once, then each after its recorded gap", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const r = new Replayer(store, eventsAt([0, 1, 3]), { speed: 1, clock });
  r.start();
  expect(fed(store)).toBe(1);
  clock.advance(999);
  expect(fed(store)).toBe(1);
  clock.advance(1);
  expect(fed(store)).toBe(2);
  clock.advance(1999);
  expect(fed(store)).toBe(2);
  clock.advance(1);
  expect(fed(store)).toBe(3);
  expect(store.getSnapshot().ui.replay).toMatchObject({ active: true, position: 3, total: 3, done: true, speed: 1 });
  expect(clock.pending).toBe(0);
});

test("5× replay waits a fifth of the gap", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  new Replayer(store, eventsAt([0, 10, 20]), { speed: 5, clock }).start();
  expect(fed(store)).toBe(1);
  clock.advance(1999);
  expect(fed(store)).toBe(1);
  clock.advance(1);
  expect(fed(store)).toBe(2);
});

test("a very long gap never waits more than the cap", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  new Replayer(store, eventsAt([0, 8285]), { speed: 1, clock }).start(); // the real run has a 2 h gap
  clock.advance(1999);
  expect(fed(store)).toBe(1);
  clock.advance(1);
  expect(fed(store)).toBe(2);
  // and the cap can be changed
  const clock2 = new FakeClock();
  const store2 = new TuiStore();
  new Replayer(store2, eventsAt([0, 8285]), { speed: 1, clock: clock2, maxGapMs: 300 }).start();
  clock2.advance(300);
  expect(fed(store2)).toBe(2);
});

test("instant replay feeds everything in one go and resolves done", async () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  let notified = 0;
  store.subscribe(() => notified++);
  const events = sampleEvents();
  const r = new Replayer(store, events, { speed: "instant", clock });
  r.start();
  expect(fed(store)).toBe(events.length);
  expect(clock.pending).toBe(0);
  await r.done;
  expect(store.getSnapshot().ui.replay).toMatchObject({ position: events.length, total: events.length, done: true, speed: "instant" });
  expect(notified).toBeLessThanOrEqual(3); // not one per event
});

test("pause stops events; resume continues with the time that was left", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const r = new Replayer(store, eventsAt([0, 2, 4]), { speed: 1, clock });
  r.start();
  clock.advance(500);
  r.toggle(); // pause with 1500 ms left
  expect(store.getSnapshot().ui.replay.paused).toBe(true);
  clock.advance(60_000);
  expect(fed(store)).toBe(1);
  r.toggle(); // resume
  expect(store.getSnapshot().ui.replay.paused).toBe(false);
  clock.advance(1499);
  expect(fed(store)).toBe(1);
  clock.advance(1);
  expect(fed(store)).toBe(2);
});

test("a replay that starts paused waits for resume", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const r = new Replayer(store, eventsAt([0, 1]), { speed: 1, clock, startPaused: true });
  r.start();
  clock.advance(10_000);
  expect(fed(store)).toBe(0);
  r.resume();
  expect(fed(store)).toBe(1);
});

test("changing the speed mid-wait keeps the part of the wait that already passed", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const r = new Replayer(store, eventsAt([0, 1.5, 2]), { speed: 1, clock }); // gap 1500 ms at 1×
  r.start();
  clock.advance(750); // half waited
  r.setSpeed(5); // full gap at 5× is 300 ms; half of it is left
  expect(store.getSnapshot().ui.replay.speed).toBe(5);
  clock.advance(149);
  expect(fed(store)).toBe(1);
  clock.advance(1);
  expect(fed(store)).toBe(2);
});

test("switching to instant mid-replay flushes the rest", async () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const events = sampleEvents();
  const r = new Replayer(store, events, { speed: 1, clock });
  r.start();
  clock.advance(5000);
  expect(fed(store)).toBeLessThan(events.length);
  r.setSpeed("instant");
  expect(fed(store)).toBe(events.length);
  await r.done;
  expect(clock.pending).toBe(0);
});

test("stop ends the replay without feeding more", async () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  const r = new Replayer(store, eventsAt([0, 1, 2]), { speed: 1, clock });
  r.start();
  r.stop();
  clock.advance(10_000);
  expect(fed(store)).toBe(1);
  await r.done;
});

test("an empty run is done at once", async () => {
  const store = new TuiStore();
  const r = new Replayer(store, [], { speed: 5, clock: new FakeClock() });
  r.start();
  await r.done;
  expect(store.getSnapshot().ui.replay).toMatchObject({ active: true, position: 0, total: 0, done: true });
});

test("the store ends up in the same state whatever the speed", () => {
  const events = sampleEvents();
  const a = new TuiStore();
  new Replayer(a, events, { speed: "instant", clock: new FakeClock() }).start();
  const clock = new FakeClock();
  const b = new TuiStore();
  new Replayer(b, events, { speed: 20, clock }).start();
  clock.advance(60_000);
  expect(b.getSnapshot().view).toEqual(a.getSnapshot().view);
  expect(b.getSnapshot().meta).toEqual(a.getSnapshot().meta);
});

test("events recorded in the same second still feed in order", () => {
  const clock = new FakeClock();
  const store = new TuiStore();
  new Replayer(store, logEvents(5), { speed: 1, clock }).start();
  clock.advance(4000);
  expect(fed(store)).toBe(5);
  expect(store.getSnapshot().view.terminal.map((l) => l.text.trim())).toEqual(["line 1", "line 2", "line 3", "line 4", "line 5"]);
});
