/** @jsxImportSource @opentui/react */
// The interactive screen: input bar, history, focus, the cost question, Ctrl-C, q. The controller runs the toy language
// against a fake Savant; nothing touches the network.
import { afterAll, afterEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { openRun } from "@submigrate/core/run";
import { App } from "../src/app";
import { Controller, type ControllerDeps } from "../src/controller";
import { InputModel } from "../src/input-model";
import { fakeSubqFetch, hangUntilAborted, redToyRun, testConfig, tmpDir, waitFor } from "./harness";

type Setup = Awaited<ReturnType<typeof testRender>>;
let setup: Setup | undefined;
const controllers: Controller[] = [];
const bases: string[] = [];

function close(s: Setup | undefined): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  s?.renderer.destroy();
}
afterEach(async () => {
  close(setup);
  setup = undefined;
  for (const c of controllers.splice(0)) await c.shutdown(500);
});
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

interface Mounted {
  s: Setup;
  c: Controller;
  input: InputModel;
  quits: { n: number };
  frame(): Promise<string>;
  type(text: string): Promise<string>;
  enter(): Promise<string>;
}

async function mount(opts: { deps?: Partial<ControllerDeps>; runId?: string; width?: number; height?: number; now?: () => number; run?: Awaited<ReturnType<typeof redToyRun>> } = {}): Promise<Mounted> {
  const run = opts.run ?? (await redToyRun(bases));
  const config = testConfig(run.cfg.runsDir);
  const quits = { n: 0 };
  const c = new Controller({ config, fetch: fakeSubqFetch().fetch, tailPollMs: 20, ...opts.deps, quit: () => void quits.n++ });
  controllers.push(c);
  if (opts.runId !== "none") await c.openRun(opts.runId ?? run.id, { quiet: true });
  else c.welcome();
  const input = new InputModel();
  setup = await testRender(<App version="0" controller={c} input={input} onQuit={() => void quits.n++} {...(opts.now ? { now: opts.now } : {})} />, {
    width: opts.width ?? 100,
    height: opts.height ?? 30,
    exitOnCtrlC: false,
  });
  // testRender switches React's act() checks on; our updates come from the store and key presses, not from act(), so switch them off again.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  const s = setup;
  const frame = async (): Promise<string> => {
    await Bun.sleep(15);
    await s.renderOnce();
    return s.captureCharFrame();
  };
  await frame();
  return {
    s,
    c,
    input,
    quits,
    frame,
    type: async (text) => {
      await s.mockInput.typeText(text);
      return frame();
    },
    enter: async () => {
      s.mockInput.pressEnter();
      await Bun.sleep(30);
      return frame();
    },
  };
}

const rows = (frame: string): string[] => frame.split("\n");

test("the start screen is the app with no run: welcome lines, a focused input bar, hints; every row fits 80×24", async () => {
  const base = await tmpDir(bases);
  const config = testConfig(path.join(base, "runs"));
  const c = new Controller({ config, quit: () => undefined });
  controllers.push(c);
  c.welcome();
  const input = new InputModel();
  setup = await testRender(<App version="0" controller={c} input={input} onQuit={() => undefined} />, { width: 80, height: 24, exitOnCtrlC: false });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  await Bun.sleep(15);
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  const r = rows(frame);
  expect(r[0]).toContain("SubMigrate · no run");
  expect(frame).toContain("start a migration:  /migrate <repo> --to <lang>");
  expect(frame).toContain("type /help for the commands, or /migrate <repo> --to <lang>"); // the input's placeholder
  expect(r[22]).toContain("idle");
  expect(r[23]).toContain("⏎ send · ↑↓ history · tab panels · /help · ctrl-c quit");
  expect(r.length).toBeGreaterThanOrEqual(24);
  for (const row of r) expect(row.length).toBeLessThanOrEqual(80);
  expect(r[19]).toContain("╭"); // the input bar's top border: 3 rows above the status row
  expect(r[20]).toContain("›");
});

test("typing a command and pressing Enter runs it: the line is echoed and its answer is in the feed", async () => {
  const m = await mount();
  let frame = await m.type("/status");
  expect(frame).toContain("/status"); // in the input bar
  frame = await m.enter();
  expect(frame).toContain("› /status");
  expect(frame).toMatch(/stages {2}pack ✓ \d+s · lift ✓ \d+s · red ✓ \d+s · lower ○ · verify ○/);
  expect(frame).toContain("mode idle · nothing running here");
  expect(m.input.getSnapshot()).toBe(""); // the input is empty again
  expect(m.input.history).toEqual(["/status"]);
});

test("an unknown command and a bad option are red lines with a hint, not a crash", async () => {
  const m = await mount();
  await m.type("/lowr");
  let frame = await m.enter();
  expect(frame).toContain("unknown command /lowr. did you mean /lower?"); // long lines of the app's own wrap instead of being cut
  expect(frame).toContain("list.");
  await m.type("/lower --concurrency 0");
  frame = await m.enter();
  expect(frame).toContain("/lower: --concurrency must be a whole number of at least 1 (got");
  const errTone = m.c.store.getSnapshot().notes.filter((n) => n.tone === "err").length;
  expect(errTone).toBe(2);
});

test("↑ and ↓ in the input walk the command history and come back to the unfinished text", async () => {
  const m = await mount();
  await m.type("/help");
  await m.enter();
  await m.type("/status");
  await m.enter();
  await m.type("/ru"); // unfinished
  m.s.mockInput.pressArrow("up");
  let frame = await m.frame();
  expect(m.input.getSnapshot()).toBe("/status");
  expect(rows(frame).some((r) => r.includes("› /status"))).toBe(true);
  m.s.mockInput.pressArrow("up");
  await m.frame();
  expect(m.input.getSnapshot()).toBe("/help");
  m.s.mockInput.pressArrow("up"); // the oldest stays
  await m.frame();
  expect(m.input.getSnapshot()).toBe("/help");
  m.s.mockInput.pressArrow("down");
  m.s.mockInput.pressArrow("down");
  frame = await m.frame();
  expect(m.input.getSnapshot()).toBe("/ru");
  // a recalled line can be edited and sent
  m.s.mockInput.pressArrow("up");
  await m.frame();
  await m.type(" now");
  expect(m.input.getSnapshot()).toBe("/status now");
  frame = await m.enter();
  expect(frame).toContain("/status takes no arguments");
});

test("Tab moves focus input → feed → modules → input, Shift-Tab goes back, Esc returns to the input", async () => {
  const m = await mount({ width: 120, height: 30 });
  const focus = (): string => m.c.store.getSnapshot().ui.focus;
  expect(focus()).toBe("input");
  m.s.mockInput.pressTab();
  expect(focus()).toBe("feed");
  let frame = await m.frame();
  expect(frame).toContain("↑↓ PgUp PgDn scroll · tab next panel · esc input · q quit");
  m.s.mockInput.pressTab();
  expect(focus()).toBe("modules");
  frame = await m.frame();
  expect(frame).toContain("↑↓ select module");
  m.s.mockInput.pressTab();
  expect(focus()).toBe("input");
  m.s.mockInput.pressTab({ shift: true });
  expect(focus()).toBe("modules");
  m.s.mockInput.pressTab({ shift: true });
  expect(focus()).toBe("feed");
  m.s.mockInput.pressEscape();
  await Bun.sleep(30); // an Escape alone is waited out, in case it starts a longer key sequence
  expect(focus()).toBe("input");
  frame = await m.frame();
  expect(frame).toContain("⏎ send · ↑↓ history");
  // without the side panel there is no modules stop
  m.s.resize(80, 24);
  await m.frame();
  m.s.mockInput.pressTab();
  expect(focus()).toBe("feed");
  m.s.mockInput.pressTab();
  expect(focus()).toBe("input");
});

test("the typed text goes to the input only while it has focus; q quits only when it does not", async () => {
  const m = await mount();
  await m.type("quit please");
  expect(m.input.getSnapshot()).toBe("quit please");
  expect(m.quits.n).toBe(0); // the q in "quit" was typing
  m.s.mockInput.pressTab(); // feed
  await m.frame();
  await m.s.mockInput.typeText("xyz");
  await m.frame();
  expect(m.input.getSnapshot()).toBe("quit please"); // nothing typed into a panel
  m.s.mockInput.pressKey("q");
  await m.frame();
  expect(m.quits.n).toBe(1);
});

test("/ from a panel jumps to the input with the slash typed; ? with an empty input shows the help", async () => {
  const m = await mount();
  m.s.mockInput.pressTab();
  await m.frame();
  m.s.mockInput.pressKey("/");
  await m.frame();
  expect(m.c.store.getSnapshot().ui.focus).toBe("input");
  expect(m.input.getSnapshot()).toBe("/");
  await m.s.mockInput.typeText("status");
  expect(m.input.getSnapshot()).toBe("/status");
  m.input.submit(); // clear
  await m.frame();
  m.s.mockInput.pressKey("?");
  await Bun.sleep(30);
  const frame = await m.frame();
  expect(frame).toContain("keys: tab moves between input, feed and modules"); // the end of the help; the feed follows the newest line
  expect(m.input.getSnapshot()).toBe(""); // the ? was not typed
  await m.s.mockInput.typeText("a?");
  expect(m.input.getSnapshot()).toBe("a?"); // inside a line it is just a character
});

test("/quit always works, /help lists the commands, plain text says chat is coming", async () => {
  const m = await mount({ height: 40 });
  await m.type("/help");
  const frame = await m.enter();
  for (const name of ["/migrate <repo> --to <lang>", "/lower [--concurrency n]", "/cancel", "/export <dir>"]) expect(frame).toContain(name);
  await m.type("why did compliance fail?");
  expect(await m.enter()).toContain("chat with Savant arrives in T4");
  await m.type("/quit");
  await m.enter();
  expect(m.quits.n).toBe(1);
});

// ── the cost question ──

test("/lower asks first: the question shows the spend, n or Esc cancels, y or Enter runs; q and typing do nothing meanwhile", async () => {
  const f = fakeSubqFetch();
  const m = await mount({ deps: { fetch: f.fetch } });
  await m.type("/lower");
  let frame = await m.enter();
  expect(frame).toContain("CONFIRM");
  expect(frame).toContain("Run lower on " + m.c.runId + "?");
  expect(frame).toContain("calls Savant in: lower");
  expect(frame).toContain("Savant spend today so far: $0.00 (1 run)");
  expect(frame).toContain("per-run limit: $10.00 (SUBMIGRATE_MAX_RUN_USD)");
  expect(frame).toContain("typical full migration so far: about $1–2");
  expect(frame).toContain("y / Enter: go on · n / Esc: cancel");
  expect(m.c.hasDialog()).toBe(true);
  expect(f.tasks).toEqual([]);

  await m.s.mockInput.typeText("qq"); // swallowed: not typed, not quit
  await m.frame();
  expect(m.input.getSnapshot()).toBe("");
  expect(m.quits.n).toBe(0);

  await m.s.mockInput.pressKey("n");
  await Bun.sleep(30);
  frame = await m.frame();
  expect(frame).not.toContain("CONFIRM");
  expect(frame).toContain("cancelled: nothing was run");
  expect(f.tasks).toEqual([]);

  await m.type("/lower");
  await m.enter();
  m.s.mockInput.pressEscape();
  await Bun.sleep(30);
  expect(m.c.hasDialog()).toBe(false);
  expect(f.tasks).toEqual([]);

  await m.type("/lower");
  await m.enter();
  expect(m.c.hasDialog()).toBe(true);
  m.s.mockInput.pressKey("y");
  await waitFor(() => m.c.store.getSnapshot().view.stages.lower.status === "done", "lower to finish");
  frame = await m.frame();
  expect(frame).not.toContain("CONFIRM");
  expect(frame).toContain("lower finished: 5/5 tests passing");
  expect(f.tasks).toEqual(["IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta", "IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES"]);

  await m.type("/verify");
  await m.enter();
  m.s.mockInput.pressEnter(); // Enter answers yes
  await waitFor(() => m.c.store.getSnapshot().view.stages.verify.status === "done", "verify to finish");
});

test("the question fits an 80×24 screen and keeps its key hint on the last row", async () => {
  const m = await mount({ width: 80, height: 24 });
  await m.type("/lower");
  const frame = await m.enter();
  const r = rows(frame);
  const hintRow = r.findIndex((x) => x.includes("y / Enter: go on"));
  expect(hintRow).toBeGreaterThan(2);
  expect(hintRow).toBeLessThan(19);
  for (const row of r) expect(row.length).toBeLessThanOrEqual(80);
});

// ── Ctrl-C ──

test("Ctrl-C with nothing running quits; typing is not affected by it", async () => {
  const m = await mount();
  await m.type("abc");
  m.s.mockInput.pressCtrlC();
  await Bun.sleep(30);
  expect(m.quits.n).toBe(1);
  expect(m.input.getSnapshot()).toBe("abc");
});

test("Ctrl-C while a stage runs cancels it (status: cancelling…), and a second press within 2 s quits", async () => {
  let started!: () => void;
  const hang = new Promise<void>((r) => (started = r));
  const f = fakeSubqFetch(async (r) => {
    if (r.kind === "IMPLEMENT ONE MODULE" && r.module === "alpha") {
      started();
      await Bun.sleep(150); // the stage takes a moment to notice the cancel, as a real one does
      return hangUntilAborted(r.signal);
    }
    return undefined;
  });
  const clock = { t: 1_000_000 };
  const m = await mount({ deps: { fetch: f.fetch, confirm: async () => true }, now: () => clock.t });
  await m.type("/lower");
  await m.enter();
  await hang;
  expect(m.c.isRunning()).toBe(true);
  let frame = await m.frame();
  expect(frame).toContain("● live · lower");
  expect(frame).toContain("ctrl-c cancel run");

  m.s.mockInput.pressCtrlC();
  await Bun.sleep(30);
  frame = await m.frame();
  expect(m.quits.n).toBe(0);
  expect(frame).toContain("cancelling");
  expect(frame).toContain("Ctrl-C again within 2 s quits");
  expect(m.c.store.getSnapshot().session.cancelling).toBe(true);

  clock.t += 1500;
  m.s.mockInput.pressCtrlC();
  await Bun.sleep(30);
  expect(m.quits.n).toBe(1);
  await waitFor(() => !m.c.isRunning(), "the stage to stop");
  expect(m.c.store.getSnapshot().view.stages.lower.status).toBe("failed");
});

test("Ctrl-C while the question is open closes it instead of quitting", async () => {
  const f = fakeSubqFetch();
  const m = await mount({ deps: { fetch: f.fetch } });
  await m.type("/lower");
  await m.enter();
  expect(m.c.hasDialog()).toBe(true);
  m.s.mockInput.pressCtrlC();
  await Bun.sleep(30);
  expect(m.c.hasDialog()).toBe(false);
  expect(m.quits.n).toBe(0);
  expect(f.tasks).toEqual([]);
});

// ── watching another process, status line ──

test("a run driven by another process shows up live, with 'attached' in the status line", async () => {
  const run = await redToyRun(bases);
  const m = await mount({ run });
  const other = await openRun(testConfig(run.cfg.runsDir), run.id);
  await other.setStage("lower", "running");
  await other.events.emit({ type: "log", payload: { level: "info", message: "hello from the other terminal" } });
  await waitFor(() => m.c.mode === "attached", "attached mode");
  const frame = await m.frame();
  expect(frame).toContain("hello from the other terminal");
  expect(frame).toContain("◉ attached");
  expect(rows(frame)[0]).toContain("LOWER");
  await m.type("/lower");
  expect(await m.enter()).toContain("this run is running in another process; you can watch it");
});

test("console output while the app runs goes into the feed instead of the screen", async () => {
  const m = await mount();
  const { captureConsole } = await import("../src/console-capture");
  const restore = captureConsole((level, text) => m.c.log(level, text));
  console.warn("something odd happened");
  console.log("a debug line");
  restore();
  const frame = await m.frame();
  expect(frame).toContain("something odd happened");
  expect(frame).toContain("a debug line");
  expect(m.c.store.getSnapshot().notes.map((n) => n.tone)).toEqual(["warn", "dim"]);
});

test("the layout holds at 80×24, 100×30 and 200×60, and a terminal that is too small says so", async () => {
  for (const [w, h] of [[80, 24], [100, 30], [200, 60]] as const) {
    const m = await mount({ width: w, height: h });
    await m.type("/status");
    const frame = await m.enter();
    const r = rows(frame);
    for (const row of r) expect(row.length).toBeLessThanOrEqual(w);
    expect(r[h - 1]).toContain("ctrl-c quit");
    expect(frame).toContain("› /status");
    if (w >= 100) expect(frame).toContain("MODULES");
    close(m.s);
    setup = undefined;
  }
  const small = await mount({ width: 30, height: 8 });
  expect(await small.frame()).toContain("too small");
});
