// Plain-logic tests: the cost guard's decisions and text, the Ctrl-C rules, the input history, console capture, store additions.
import { expect, test } from "bun:test";
import { COMMANDS } from "../src/commands";
import { captureConsole } from "../src/console-capture";
import { tuiWords } from "../src/controller";
import { costDialog, DAY_LIMIT_USD, needsCostGuard, PAID_STAGES, spendToday } from "../src/cost-guard";
import { HISTORY_MAX, InputModel } from "../src/input-model";
import { createCtrlC, CTRL_C_WINDOW_MS, type CtrlCEnv } from "../src/keys";
import { dialogLines, feedEntries, statusReport, visibleFeed } from "../src/model";
import { TuiStore } from "../src/store";
import { sampleEvents } from "./sample-run";

// ── cost guard ──

test("only stages that call Savant need the question; pack alone does not", () => {
  expect(PAID_STAGES).toEqual(["lift", "red", "lower", "verify"]);
  expect(needsCostGuard([])).toBe(false);
  expect(needsCostGuard(["pack"])).toBe(false);
  for (const s of PAID_STAGES) expect(needsCostGuard([s])).toBe(true);
  expect(needsCostGuard(["pack", "lift", "red", "lower", "verify"])).toBe(true);
  // every command that runs stages is marked paid in the command table; the others are not
  const paid = COMMANDS.filter((c) => c.paid).map((c) => c.name);
  expect(paid).toEqual(["migrate", "resume", "lift", "red", "lower", "verify"]);
});

test("today's spend sums the runs created today and ignores other days", () => {
  const now = new Date(2026, 11, 19, 15, 0, 0); // local time
  const run = (createdAt: Date, usd: number) => ({ createdAt: createdAt.toISOString(), totals: { savant: { costUsd: usd } } });
  const s = spendToday(
    [run(new Date(2026, 11, 19, 0, 0, 1), 1.26), run(new Date(2026, 11, 19, 23, 59, 59), 0.5), run(new Date(2026, 11, 18, 23, 59, 59), 9), run(new Date(2026, 11, 20, 0, 0, 0), 7), { createdAt: "not a date", totals: { savant: { costUsd: 99 } } }],
    now,
  );
  expect(s.runs).toBe(2);
  expect(s.usd).toBeCloseTo(1.76, 6);
  expect(spendToday([], now)).toEqual({ usd: 0, runs: 0 });
});

test("the question names what runs, what was spent today, the per-run limit and the typical cost", () => {
  const d = costDialog({ title: "Run lower on r1?", what: ["stages to run: lower → verify"], stages: ["lower", "verify"], today: { usd: 1.26, runs: 1 }, runLimitUsd: 10, runSpentUsd: 0.4 });
  expect(d.lines).toEqual([
    "stages to run: lower → verify",
    "calls Savant in: lower → verify",
    "Savant spend today so far: $1.26 (1 run)",
    "this run has spent $0.40 already",
    "per-run limit: $10.00 (SUBMIGRATE_MAX_RUN_USD): a stage stops when the run reaches it",
    "typical full migration so far: about $1–2",
  ]);
  expect(d.warnings).toEqual([]);
  expect(d.hint).toBe("y / Enter: go on · n / Esc: cancel");
});

test("above $40 a day (or a per-run limit above $10) the question carries a warning", () => {
  const base = { title: "t", what: [], stages: ["lower"] as const, runLimitUsd: 10 };
  expect(costDialog({ ...base, today: { usd: DAY_LIMIT_USD, runs: 3 } }).warnings).toEqual([]); // exactly $40 is not over
  const over = costDialog({ ...base, today: { usd: 40.01, runs: 3 } }).warnings;
  expect(over).toHaveLength(1);
  expect(over[0]).toContain("$40.01");
  expect(over[0]).toContain("$40 a day");
  const limit = costDialog({ ...base, today: { usd: 0, runs: 0 }, runLimitUsd: 25 }).warnings;
  expect(limit[0]).toContain("per-run limit $25.00 is above the $10 per run");
});

test("dialogLines fit the box: wrapped, the key hint always last, long text cut", () => {
  const d = costDialog({ title: "Start migrating https://github.com/jmespath/jmespath.py to go?", what: ["a ".repeat(80)], stages: ["lift"], today: { usd: 50, runs: 9 }, runLimitUsd: 10 });
  const wide = dialogLines({ id: 1, ...d }, 70, 20);
  expect(wide[0]!.text).toContain("Start migrating");
  expect(wide.at(-1)!.text).toBe("y / Enter: go on · n / Esc: cancel");
  for (const l of wide) expect(l.text.length).toBeLessThanOrEqual(70);
  expect(wide.some((l) => l.tone === "warn")).toBe(true);
  const tiny = dialogLines({ id: 1, ...d }, 40, 8);
  expect(tiny).toHaveLength(8);
  expect(tiny.at(-1)!.text.startsWith("y / Enter")).toBe(true);
  expect(tiny.some((l) => l.text === "…")).toBe(true);
});

// ── Ctrl-C ──

function ctrlCEnv(over: Partial<CtrlCEnv> = {}): { env: CtrlCEnv; calls: string[]; time: { t: number }; later: (() => void)[] } {
  const calls: string[] = [];
  const time = { t: 1000 };
  const later: (() => void)[] = [];
  const env: CtrlCEnv = {
    isBusy: () => false,
    cancel: () => void calls.push("cancel"),
    quit: () => void calls.push("quit"),
    now: () => time.t,
    setNotice: (t) => void calls.push("notice:" + t),
    later: (fn) => void later.push(fn),
    ...over,
  };
  return { env, calls, time, later };
}

test("Ctrl-C with nothing running quits at once", () => {
  const { env, calls } = ctrlCEnv();
  createCtrlC(env).press();
  expect(calls).toEqual(["notice:null", "quit"]);
});

test("Ctrl-C while a stage runs cancels it; a second press within 2 s quits", () => {
  const { env, calls, time } = ctrlCEnv({ isBusy: () => true });
  const c = createCtrlC(env);
  c.press();
  expect(calls).toEqual(["cancel", "notice:Ctrl-C again within 2 s quits"]);
  time.t += CTRL_C_WINDOW_MS; // exactly 2 s later still counts
  c.press();
  expect(calls.at(-1)).toBe("quit");
  expect(calls.filter((x) => x === "cancel")).toHaveLength(1);
});

test("a second Ctrl-C after more than 2 s cancels again instead of quitting, and the notice goes away by itself", () => {
  const { env, calls, time, later } = ctrlCEnv({ isBusy: () => true });
  const c = createCtrlC(env);
  c.press();
  time.t += CTRL_C_WINDOW_MS + 1;
  later[0]!(); // the timer for the first press
  expect(calls.at(-1)).toBe("notice:null");
  c.press();
  expect(calls.filter((x) => x === "cancel")).toHaveLength(2);
  expect(calls).not.toContain("quit");
  later[0]!(); // the first press's timer must not clear the second press's notice
  expect(calls.at(-1)).toBe("notice:Ctrl-C again within 2 s quits");
  later[1]!();
  expect(calls.at(-1)).toBe("notice:null");
});

test("Ctrl-C while the stage has just stopped (nothing runs any more) quits", () => {
  let busy = true;
  const { env, calls } = ctrlCEnv({ isBusy: () => busy });
  const c = createCtrlC(env);
  c.press(); // cancel
  busy = false; // the stage stopped
  c.press();
  expect(calls.at(-1)).toBe("quit");
});

// ── input history ──

test("input history: Enter remembers lines (not blanks or repeats), ↑ walks back, ↓ forward to the unfinished text", () => {
  const m = new InputModel();
  const seen: string[] = [];
  m.subscribe(() => seen.push(m.getSnapshot()));
  expect(m.submit("  ")).toBe("");
  expect(m.history).toEqual([]);
  m.setValue("/status");
  expect(m.submit()).toBe("/status");
  expect(m.getSnapshot()).toBe("");
  m.submit("/help");
  m.submit("/help"); // same line twice in a row: kept once
  expect(m.history).toEqual(["/status", "/help"]);
  m.setValue("/lo"); // being typed
  m.up();
  expect(m.getSnapshot()).toBe("/help");
  m.up();
  expect(m.getSnapshot()).toBe("/status");
  m.up(); // already the oldest
  expect(m.getSnapshot()).toBe("/status");
  m.down();
  expect(m.getSnapshot()).toBe("/help");
  m.down();
  expect(m.getSnapshot()).toBe("/lo"); // back to what was being typed
  m.down();
  expect(m.getSnapshot()).toBe("/lo");
  m.up();
  m.setValue("/hel"); // editing a recalled line ends the walk
  m.up();
  expect(m.getSnapshot()).toBe("/help");
  expect(seen.length).toBeGreaterThan(5);
});

test("the history keeps the last 100 lines", () => {
  const m = new InputModel();
  for (let i = 0; i < HISTORY_MAX + 20; i++) m.submit("/cmd " + i);
  expect(m.history).toHaveLength(HISTORY_MAX);
  expect(m.history[0]).toBe("/cmd 20");
  expect(m.history.at(-1)).toBe("/cmd " + (HISTORY_MAX + 19));
});

// ── console capture ──

test("console output is caught and turned into lines for the feed, then restored", () => {
  const got: string[] = [];
  const originalLog = console.log;
  const restore = captureConsole((level, text) => got.push(level + ":" + text));
  console.log("plain", { a: 1 });
  console.info("multi\nline");
  console.warn("careful %d", 3);
  console.error(new Error("bad").message);
  console.debug("   ");
  restore();
  expect(got).toEqual(["info:plain { a: 1 }", "info:multi", "info:line", "warn:careful 3", "error:bad"]);
  expect(console.log).toBe(originalLog);
});

// ── the app's own lines in the feed, texts ──

test("notes sit in the feed where they were said, among the run's own lines", () => {
  const store = new TuiStore();
  const events = sampleEvents();
  store.feedMany(events.slice(0, 4));
  store.note("first note", "dim");
  store.feedMany(events.slice(4, 8));
  store.notes(["second", "third"], "warn");
  const snap = store.getSnapshot();
  const entries = feedEntries(snap.view, snap.notes);
  const texts = entries.map((e) => e.text.trim());
  expect(texts.indexOf("first note")).toBeGreaterThan(0);
  expect(texts.indexOf("first note")).toBeLessThan(texts.length - 3);
  expect(texts.slice(-2)).toEqual(["second", "third"]);
  expect(entries.find((e) => e.text === "second")!.tone).toBe("warn");
  // a note comes before lines that arrive later, and after the ones before it
  const idx = texts.indexOf("first note");
  expect(entries[idx - 1]!.key.startsWith("e")).toBe(true);
  expect(entries[idx + 1]!.key.startsWith("e")).toBe(true);
  expect(store.feedLength()).toBe(snap.view.terminal.length + 3);
  expect(visibleFeed(entries, 0, 3, 80).lines.map((l) => l.text)).toEqual(entries.slice(-3).map((e) => e.text));
  expect(visibleFeed(entries, 1, 3, 80).lines.map((l) => l.text)).toEqual(entries.slice(-4, -1).map((e) => e.text));
});

test("a scrolled-up reader keeps their place when a note arrives, and reset starts over for another run", () => {
  const store = new TuiStore({ focus: "input" });
  store.feedMany(sampleEvents());
  store.scrollFeed(2, 5);
  store.note("hello");
  expect(store.getSnapshot().ui.feedOffset).toBe(3);
  store.setSession({ mode: "live", running: "lower" });
  const dialogId = store.openDialog({ title: "t", lines: [], warnings: [], hint: "h" });
  expect(store.getSnapshot().ui.dialog).toMatchObject({ id: dialogId, title: "t" });
  store.reset({ runId: "other" });
  const snap = store.getSnapshot();
  expect(snap.view.terminal).toEqual([]);
  expect(snap.notes).toEqual([]);
  expect(snap.run.runId).toBe("other");
  expect(snap.ui).toMatchObject({ focus: "input", feedOffset: 0, selectedModule: 0, dialog: null });
  expect(snap.session).toMatchObject({ mode: "live", running: "lower" }); // what the app is doing is not the run's
});

test("Tab cycles input → feed → modules and Shift-Tab goes back; without a side panel there is no modules stop", () => {
  const store = new TuiStore({ focus: "input" });
  const seq = (n: number, hasSide: boolean, reverse = false): string[] => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      store.cycleFocus(hasSide, { input: true, reverse });
      out.push(store.getSnapshot().ui.focus);
    }
    return out;
  };
  expect(seq(4, true)).toEqual(["feed", "modules", "input", "feed"]);
  expect(seq(4, true, true)).toEqual(["input", "modules", "feed", "input"]);
  store.setFocus("input");
  expect(seq(3, false)).toEqual(["feed", "input", "feed"]);
});

test("the notice, the quitting flag and what is running show up in the status line", () => {
  const store = new TuiStore({ run: { runId: "r1", project: "toy", targetLanguage: "go" } });
  store.feedMany(sampleEvents());
  store.setSession({ mode: "live", running: "lower", cancelling: true });
  const report = statusReport(store.getSnapshot());
  expect(report[0]).toBe("run r1 · toy → go · worker savant-low");
  expect(report[1]).toBe("stages  pack ✓ 2s · lift ✓ 58s · red ✓ 11s · lower ✓ 1m 42s · verify ✓ 7s");
  expect(report).toContain("modules 3: 3 green");
  expect(report).toContain("tests 12/12 · fixtures 30/30 · parity 10/10 · speedup 2.50×");
  expect(report).toContain("Savant $0.84 · 3 calls · cache 95% · worked 3m 00s");
  expect(report.at(-1)).toBe("mode live · running lower (cancelling)");
  expect(statusReport(new TuiStore().getSnapshot())[0]).toContain("no run open");
});

test("the controller says /resume where the core says 'submigrate resume <id>'", () => {
  expect(tuiWords("edit it, then: submigrate resume jmespath-py-go-20261219-101436")).toBe("edit it, then: /resume");
  expect(tuiWords("cannot run lower: red has not finished (run: submigrate red toy-run-1)")).toBe("cannot run lower: red has not finished (run: /red)");
  expect(tuiWords("nothing to run: those stages are already done (use --force to redo them)")).toBe("nothing to run: those stages are already done (add --force to redo them, e.g. /lift --force)");
  expect(tuiWords("lower finished: 59/59 tests passing")).toBe("lower finished: 59/59 tests passing");
});
