import { expect, test } from "bun:test";
import { kpis, reduceAll } from "@submigrate/schemas/view";
import { orderedModules, TuiStore } from "../src/store";
import { FINAL_TOTALS, logEvents, sampleEvents } from "./sample-run";

test("feeding a recorded run gives the same ViewState as reduceAll", () => {
  const store = new TuiStore();
  const events = sampleEvents();
  for (const e of events) store.feed(e);
  const snap = store.getSnapshot();
  expect(snap.view).toEqual(reduceAll(events));
  expect(snap.meta.eventCount).toBe(events.length);
});

test("the final numbers match what the run recorded", () => {
  const store = new TuiStore();
  store.feedMany(sampleEvents());
  const { view } = store.getSnapshot();
  const k = kpis(view);
  expect(k.tests).toEqual({ passed: 12, total: 12 });
  expect(k.parity).toEqual({ matched: 10, total: 10, pct: 100 });
  expect(k.speedupX).toBe(2.5);
  expect(k.savantCostUsd).toBe(FINAL_TOTALS.savant.costUsd);
  expect(k.cacheHitWarmPct).toBe(95);
  expect(view.totals.fixtures).toEqual({ passed: 30, total: 30 });
  expect(Object.values(view.modules).map((m) => [m.id, m.status, m.tests])).toEqual([
    ["lexer", "green", { passed: 4, total: 4 }],
    ["parser", "green", { passed: 5, total: 5 }],
    ["api", "green", { passed: 3, total: 3 }],
  ]);
  expect(view.stages.verify.status).toBe("done");
});

test("modules are ordered by wave, then by when they were announced", () => {
  const store = new TuiStore();
  store.feedMany(sampleEvents());
  expect(orderedModules(store.getSnapshot().view).map((m) => m.id)).toEqual(["lexer", "parser", "api"]);
});

test("the store tracks the current wave and when each stage started", () => {
  const store = new TuiStore();
  const events = sampleEvents();
  store.feedMany(events.slice(0, 17)); // up to wave_started 1
  const { meta } = store.getSnapshot();
  expect(meta.currentWave).toBe(1);
  expect(meta.stageStartedAt.lower).toBe(events[11]!.ts);
  expect(meta.started).toEqual({ input: "https://github.com/acme/toy.py", target: "go", worker: "savant-low" });
});

test("an event that is not newer than the last one is ignored", () => {
  const store = new TuiStore();
  const events = sampleEvents();
  store.feedMany(events);
  const before = store.getSnapshot();
  store.feed(events[3]!);
  expect(store.getSnapshot()).toBe(before);
});

test("subscribers are told once per feedMany, and stop being told after unsubscribe", () => {
  const store = new TuiStore();
  let calls = 0;
  const off = store.subscribe(() => calls++);
  store.feedMany(sampleEvents());
  expect(calls).toBe(1);
  store.setFocus("modules");
  expect(calls).toBe(2);
  store.setFocus("modules"); // no change, no notification
  expect(calls).toBe(2);
  off();
  store.setFocus("feed");
  expect(calls).toBe(2);
});

test("getSnapshot returns the same object until something changes", () => {
  const store = new TuiStore();
  const a = store.getSnapshot();
  expect(store.getSnapshot()).toBe(a);
  store.feed(sampleEvents()[0]!);
  expect(store.getSnapshot()).not.toBe(a);
});

test("Tab moves focus between feed and modules only when the side panel is visible", () => {
  const store = new TuiStore();
  store.cycleFocus(false);
  expect(store.getSnapshot().ui.focus).toBe("feed");
  store.cycleFocus(true);
  expect(store.getSnapshot().ui.focus).toBe("modules");
  store.cycleFocus(true);
  expect(store.getSnapshot().ui.focus).toBe("feed");
});

test("module selection stays inside the list", () => {
  const store = new TuiStore();
  store.moveSelection(1); // no modules yet: nothing happens
  expect(store.getSnapshot().ui.selectedModule).toBe(0);
  store.feedMany(sampleEvents());
  store.moveSelection(1);
  store.moveSelection(1);
  store.moveSelection(1);
  expect(store.getSnapshot().ui.selectedModule).toBe(2);
  store.moveSelection(-10);
  expect(store.getSnapshot().ui.selectedModule).toBe(0);
});

test("the feed scrolls within its range and follows again on request", () => {
  const store = new TuiStore();
  store.feedMany(logEvents(50));
  store.scrollFeed(5, 10);
  expect(store.getSnapshot().ui.feedOffset).toBe(5);
  store.scrollFeed(1000, 10);
  expect(store.getSnapshot().ui.feedOffset).toBe(40); // 50 lines, 10 shown
  store.scrollFeed(-1000, 10);
  expect(store.getSnapshot().ui.feedOffset).toBe(0);
  store.feedToTop(10);
  expect(store.getSnapshot().ui.feedOffset).toBe(40);
  store.followFeed();
  expect(store.getSnapshot().ui.feedOffset).toBe(0);
});

test("a reader who scrolled up keeps their place when new lines arrive; a follower stays at the bottom", () => {
  const store = new TuiStore();
  store.feedMany(logEvents(30));
  store.feedMany(logEvents(3, 31));
  expect(store.getSnapshot().ui.feedOffset).toBe(0);
  store.scrollFeed(4, 10);
  store.feedMany(logEvents(3, 34));
  expect(store.getSnapshot().ui.feedOffset).toBe(7);
});
