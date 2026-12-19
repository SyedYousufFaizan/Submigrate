/** @jsxImportSource @opentui/react */
import { afterEach, expect, test } from "bun:test";
import { TextAttributes } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { computeLayout, hintLine, kpiSegs, moduleIcon, moduleRows, statusSegs, formatElapsed, headerSegs } from "../src/model";
import type { ReplayControls } from "../src/replay";
import { TuiStore, type ReplaySpeed } from "../src/store";
import { segsText } from "../src/text";
import { PALETTES, paletteFor } from "../src/theme";
import { logEvents, sampleEvents, SAMPLE_RUN_ID } from "./sample-run";

type Setup = Awaited<ReturnType<typeof testRender>>;
let setup: Setup | undefined;

/** testRender unmounts inside act(), so act() checks must be on again when a renderer goes away. */
function close(s: Setup | undefined): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  s?.renderer.destroy();
}
afterEach(() => {
  close(setup);
  setup = undefined;
});

const RUN = { runId: SAMPLE_RUN_ID, project: "toy.py", targetLanguage: "go" };

function sampleStore(upTo?: number): TuiStore {
  const store = new TuiStore({ run: RUN });
  store.feedMany(upTo === undefined ? sampleEvents() : sampleEvents().slice(0, upTo));
  return store;
}

async function show(store: TuiStore, width: number, height: number, extra: { replay?: ReplayControls; onQuit?: () => void } = {}): Promise<Setup> {
  setup = await testRender(
    <App version="0" store={store} onQuit={extra.onQuit ?? (() => {})} {...(extra.replay ? { replay: extra.replay } : {})} />,
    { width, height, exitOnCtrlC: false },
  );
  // testRender switches React's act() checks on; our updates come from the store and key presses, not from act(), so switch them off again.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  await settle();
  return setup;
}

/** Lets React commit and draws a frame. */
async function settle(): Promise<string> {
  await Bun.sleep(15);
  await setup!.renderOnce();
  return setup!.captureCharFrame();
}

const lines = (frame: string): string[] => frame.split("\n");

test("header, KPI bar and key hints show the run's numbers at 80×24", async () => {
  const s = await show(sampleStore(), 80, 24);
  const frame = s.captureCharFrame();
  expect(lines(frame)[0]).toContain("SubMigrate · toy.py → go · DONE");
  expect(lines(frame)[0]).toContain("$0.84 · cache 95% · 3m 00s");
  expect(lines(frame)[1]).toContain("tests 12/12");
  expect(lines(frame)[1]).toContain("fixtures 30/30");
  expect(lines(frame)[1]).toContain("parity 10/10");
  expect(lines(frame)[1]).toContain("speedup 2.50×");
  expect(frame).toContain("q quit");
  expect(frame).toContain("▸ WAVE 2  api"); // feed lines use the CLI's wording
});

test("every row fits the terminal at 80×24, 100×30 and 200×60", async () => {
  for (const [w, h] of [[80, 24], [100, 30], [200, 60]] as const) {
    const s = await show(sampleStore(), w, h);
    const rows = lines(s.captureCharFrame()).filter((_, i, all) => i < all.length);
    expect(rows.length).toBeGreaterThanOrEqual(h);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(w);
    expect(rows[h - 1]).toContain("q quit"); // the last row is the key hints
    close(s);
  }
});

test("numbers that do not exist yet show as —", async () => {
  const s = await show(new TuiStore({ run: RUN }), 80, 24);
  const frame = s.captureCharFrame();
  expect(lines(frame)[1]).toContain("tests —");
  expect(lines(frame)[1]).toContain("fixtures —");
  expect(lines(frame)[1]).toContain("parity —");
  expect(lines(frame)[1]).toContain("speedup —");
  expect(lines(frame)[0]).toContain("cache —");
  expect(frame).toContain("waiting for events…");
});

test("the side panel is hidden below 100 columns and shown from 100", async () => {
  let s = await show(sampleStore(), 99, 30);
  expect(s.captureCharFrame()).not.toContain("MODULES");
  expect(s.captureCharFrame()).toContain("FEED · modules 3✓"); // a summary stays in the feed title
  close(s);
  s = await show(sampleStore(), 100, 30);
  const frame = s.captureCharFrame();
  expect(frame).toContain("MODULES 1/3");
  expect(frame).toMatch(/✓ lexer\s+4\/4/);
  expect(frame).toMatch(/✓ api\s+3\/3/);
  expect(frame).not.toContain("FEED · modules");
  close(s);
  s = await show(sampleStore(), 120, 30);
  expect(s.captureCharFrame()).toContain("MODULES 1/3");
});

test("resizing re-lays the screen out: the panel appears and disappears and rows keep fitting", async () => {
  const s = await show(sampleStore(), 120, 30);
  expect(s.captureCharFrame()).toContain("MODULES");
  s.resize(80, 24);
  let frame = await settle();
  expect(frame).not.toContain("MODULES");
  expect(lines(frame)[0]).toContain("toy.py → go · DONE");
  for (const row of lines(frame)) expect(row.length).toBeLessThanOrEqual(80);
  s.resize(200, 60);
  frame = await settle();
  expect(frame).toContain("MODULES");
  for (const row of lines(frame)) expect(row.length).toBeLessThanOrEqual(200);
  expect(lines(frame)[59]).toContain("q quit");
  s.resize(60, 12);
  frame = await settle();
  expect(lines(frame)[0]).toContain("SubMigrate");
  expect(lines(frame)[11]).toContain("q quit");
});

test("a terminal that is too small says so instead of drawing garbage", async () => {
  const s = await show(sampleStore(), 30, 6);
  expect(s.captureCharFrame()).toContain("too small");
});

test("Tab moves focus to the module list and ↑↓ moves the selection there", async () => {
  const s = await show(sampleStore(), 120, 30);
  expect(s.captureCharFrame()).toContain("▸ ✓ lexer");
  s.mockInput.pressTab();
  s.mockInput.pressArrow("down");
  let frame = await settle();
  expect(frame).toContain("MODULES 2/3");
  expect(frame).toContain("▸ ✓ parser");
  expect(frame).toContain("wave 1 · attempt 2 · green"); // details of the selected module
  expect(frame).toContain("select module"); // the key hints follow the focus
  s.mockInput.pressArrow("down");
  s.mockInput.pressArrow("down");
  frame = await settle();
  expect(frame).toContain("MODULES 3/3"); // stops at the last module
  s.mockInput.pressTab();
  s.mockInput.pressArrow("up");
  frame = await settle();
  expect(frame).toContain("MODULES 3/3"); // focus is back on the feed: ↑ scrolls the feed, not the list
});

test("the selected row is highlighted only while the module list has focus", async () => {
  const store = sampleStore();
  const s = await show(store, 120, 30);
  const hasInverse = (): boolean => {
    const frame = s.captureSpans();
    return frame.lines.some((l) => l.spans.some((sp) => sp.text.includes("lexer") && (sp.attributes & TextAttributes.INVERSE) !== 0));
  };
  expect(hasInverse()).toBe(false);
  s.mockInput.pressTab();
  await settle();
  expect(hasInverse()).toBe(true);
});

test("module icons follow status: ✓ green, ● working, ○ waiting, ✗ failed", async () => {
  expect(moduleIcon("green").ch).toBe("✓");
  expect(moduleIcon("coding").ch).toBe("●");
  expect(moduleIcon("oracle").ch).toBe("●");
  expect(moduleIcon("healing").ch).toBe("●");
  expect(moduleIcon("escalated").ch).toBe("●");
  expect(moduleIcon("pending").ch).toBe("○");
  expect(moduleIcon("failed").ch).toBe("✗");
  expect(moduleIcon("reverted").ch).toBe("✗");
  // mid-run: lexer green, parser healing, api pending
  const s = await show(sampleStore(18), 120, 30);
  const frame = s.captureCharFrame();
  expect(frame).toMatch(/✓ lexer\s+4\/4/);
  expect(frame).toMatch(/● parser\s+0\/5/);
  expect(frame).toMatch(/○ api\s+0\/3/);
  expect(lines(frame)[0]).toContain("LOWER wave 1/2");
});

test("the module list scrolls to keep the selection in view", () => {
  const store = new TuiStore();
  const mods = Array.from({ length: 30 }, (_, i) => ({ id: "m" + String(i).padStart(2, "0"), title: "M", wave: 0, dependsOn: [], targetPath: "x.go" }));
  store.feed({
    v: 1, seq: 1, ts: "2026-01-01T00:00:00.000Z", runId: "r", type: "ir_lifted",
    payload: { modules: mods, waves: 1, features: 1, darkCode: 0, vectors: 1, toolchain: { language: "go", buildCmd: "b", testCmd: "t" } },
  });
  store.moveSelection(25);
  const list = moduleRows(store.getSnapshot(), 8, 30);
  expect(list.rows).toHaveLength(8);
  expect(list.rows.some((r) => r.selected && r.id === "m25")).toBe(true);
  expect(list.total).toBe(30);
});

test("the feed follows the newest line; PageUp scrolls back, End follows again", async () => {
  const store = new TuiStore({ run: RUN });
  store.feedMany(logEvents(100));
  const s = await show(store, 80, 24);
  let frame = s.captureCharFrame();
  expect(frame).toContain("line 100");
  expect(frame).not.toContain("line 50\n");
  expect(frame).not.toContain("scrolled up");
  s.mockInput.pressKey("\x1b[5~"); // PageUp
  frame = await settle();
  expect(frame).toContain("scrolled up 17");
  expect(frame).toContain("line 100".replace("100", "83")); // newest visible line is now 83
  expect(frame).not.toContain("line 100");
  s.mockInput.pressKey("\x1b[F"); // End
  frame = await settle();
  expect(frame).toContain("line 100");
  expect(frame).not.toContain("scrolled up");
});

test("a reader who scrolled up keeps the same lines on screen while new events arrive", async () => {
  const store = new TuiStore({ run: RUN });
  store.feedMany(logEvents(60));
  const s = await show(store, 80, 24);
  s.mockInput.pressArrow("up");
  s.mockInput.pressArrow("up");
  await settle();
  store.feedMany(logEvents(5, 61));
  const frame = await settle();
  expect(frame).toContain("scrolled up 7");
  expect(frame).toContain("line 58"); // the line that was at the bottom two ↑ presses ago
  expect(frame).not.toContain("line 65");
});

test("replay status line shows speed, pause and progress", async () => {
  const store = sampleStore(10);
  store.setReplay({ active: true, speed: 5, position: 10, total: 28, paused: false, done: false });
  expect(segsText(statusSegs(store.getSnapshot(), 80))).toContain("▶ replay 5× · 10/28 events");
  store.setReplay({ paused: true });
  expect(segsText(statusSegs(store.getSnapshot(), 80))).toContain("❚❚ paused");
  store.setReplay({ paused: false, speed: "instant", position: 28, done: true });
  expect(segsText(statusSegs(store.getSnapshot(), 80))).toContain("✓ replay finished · 28/28 events");
  store.setReplay({ active: false });
  expect(segsText(statusSegs(store.getSnapshot(), 80))).toContain("loaded 28 events".replace("28", String(store.getSnapshot().meta.eventCount)));
  const s = await show(store, 80, 24);
  expect(lines(s.captureCharFrame())[22]).toContain(SAMPLE_RUN_ID);
});

test("key hints keep 'q quit' and drop other hints when the row is narrow", () => {
  const store = sampleStore(10);
  store.setReplay({ active: true, speed: 5, position: 10, total: 28, paused: false, done: false });
  const wide = hintLine(store.getSnapshot(), 120);
  expect(wide).toContain("space pause/resume");
  expect(wide).toContain("1-4 speed");
  const narrow = hintLine(store.getSnapshot(), 40);
  expect(narrow.length).toBeLessThanOrEqual(40);
  expect(narrow).toContain("q quit");
  const finished = sampleStore();
  finished.setReplay({ active: true, done: true });
  expect(hintLine(finished.getSnapshot(), 120)).not.toContain("space");
});

function fakeReplay(): ReplayControls & { toggles: number; speeds: ReplaySpeed[] } {
  const r = {
    toggles: 0,
    speeds: [] as ReplaySpeed[],
    toggle() {
      r.toggles++;
    },
    setSpeed(sp: ReplaySpeed) {
      r.speeds.push(sp);
    },
  };
  return r;
}

test("space pauses/resumes and 1-4 pick 1×, 5×, 20×, instant", async () => {
  const replay = fakeReplay();
  const s = await show(sampleStore(), 80, 24, { replay });
  s.mockInput.pressKey(" ");
  s.mockInput.pressKey("1");
  s.mockInput.pressKey("2");
  s.mockInput.pressKey("3");
  s.mockInput.pressKey("4");
  s.mockInput.pressKey("5"); // not a speed
  await settle();
  expect(replay.toggles).toBe(1);
  expect(replay.speeds).toEqual([1, 5, 20, "instant"]);
});

test("replay keys do nothing without a replay", async () => {
  const s = await show(sampleStore(), 80, 24);
  s.mockInput.pressKey(" ");
  s.mockInput.pressKey("2");
  await settle();
  expect(lines(s.captureCharFrame())[0]).toContain("DONE");
});

for (const [name, press] of [
  ["q", (s: Setup) => s.mockInput.pressKey("q")],
  ["Ctrl-C", (s: Setup) => s.mockInput.pressCtrlC()],
] as const) {
  test(name + " quits the viewer", async () => {
    let quits = 0;
    const s = await show(sampleStore(), 80, 24, { onQuit: () => quits++ });
    press(s);
    await Bun.sleep(50);
    expect(quits).toBe(1);
  });
}

test("the layout helper hides the side panel exactly below 100 columns", () => {
  expect(computeLayout(99, 24).showSide).toBe(false);
  expect(computeLayout(100, 24).showSide).toBe(true);
  expect(computeLayout(80, 24)).toMatchObject({ bodyHeight: 20, feedRows: 18, feedWidth: 80 });
  const l = computeLayout(200, 60);
  expect(l.feedWidth + l.sideWidth).toBe(200);
  expect(computeLayout(30, 6).tooSmall).toBe(true);
  expect(computeLayout(80, 24).tooSmall).toBe(false);
});

test("working time counts stage durations, not the waiting between stages", () => {
  const store = sampleStore();
  expect(segsText(headerSegs(store.getSnapshot(), 80))).toContain("3m 00s"); // 2+58+11+102+7 s, though the run spans over an hour
  expect(formatElapsed(45_000)).toBe("45s");
  expect(formatElapsed(125_000)).toBe("2m 05s");
  expect(formatElapsed(23 * 60_000 + 40_000)).toBe("23m");
  expect(formatElapsed(3_900_000)).toBe("1h 05m");
});

test("while a stage runs, the header shows the stage and the time worked so far", () => {
  const store = sampleStore(17); // lower stage running, wave 1 just started
  const text = segsText(headerSegs(store.getSnapshot(), 80));
  expect(text).toContain("LOWER wave 1/2");
  expect(text).toContain("1m 43s"); // pack 2 s + lift 58 s + red 11 s + 32 s of lower so far
});

test("KPI bar shrinks its progress bar to fit and drops it when there is no room", () => {
  const snap = sampleStore().getSnapshot();
  const wide = segsText(kpiSegs(snap, 200));
  const narrow = segsText(kpiSegs(snap, 60));
  expect(wide).toContain("▕");
  expect(narrow).not.toContain("▕");
  expect(narrow).toContain("tests 12/12");
  expect(segsText(kpiSegs(snap, 200)).length).toBeLessThanOrEqual(200);
  expect(segsText(kpiSegs(snap, 80)).length).toBeLessThanOrEqual(80);
});

test("text colors follow the terminal's light/dark mode, and are dark-terminal colors while it is unknown", () => {
  expect(paletteFor(null)).toBe(PALETTES.dark);
  expect(paletteFor("dark")).toBe(PALETTES.dark);
  expect(paletteFor("light")).toBe(PALETTES.light);
  expect(PALETTES.light.text).not.toBe(PALETTES.dark.text);
});
