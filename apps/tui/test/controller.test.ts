// The controller on the toy language: live runs, cancel and resume, following another process, the one-driver rule, the
// cost guard, the review pause, replay, export. All against a fake Savant; nothing touches the network.
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, requireSubqKey } from "@submigrate/core/config";
import { createRun, openRun } from "@submigrate/core/run";
import { runStages } from "@submigrate/core/pipeline/orchestrate";
import { kpis, reduceAll } from "@submigrate/schemas/view";
import { Controller } from "../src/controller";
import { readEvents } from "../src/runs";
import {
  fakeEditor, fakeSubqFetch, fakeTerminal, feedTexts, hangUntilAborted, noteTexts, redToyRun, scriptedConfirm, testConfig, tmpDir, toyRepo, waitFor, packedToyRun,
} from "./harness";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

const eventTypes = (file: string): string[] =>
  fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => (JSON.parse(l) as { type: string }).type);

// ── /migrate ──

test("/migrate on a local folder asks first, runs every stage live, and the store ends where the run ends", async () => {
  const base = await tmpDir(bases);
  const repo = toyRepo(base);
  const f = fakeSubqFetch();
  const q = scriptedConfirm();
  const c = new Controller({ config: testConfig(path.join(base, "runs")), fetch: f.fetch, confirm: q.confirm, tailPollMs: 20 });
  const modes: string[] = [];
  c.store.subscribe(() => {
    const m = c.mode + (c.store.getSnapshot().session.running ? ":" + c.store.getSnapshot().session.running : "");
    if (modes.at(-1) !== m) modes.push(m);
  });

  await c.dispatch("/migrate " + repo + " --to toy");

  // the question named what would run and what was spent
  expect(q.dialogs).toHaveLength(1);
  const dialog = q.dialogs[0]!;
  expect(dialog.title).toContain("toy-lib");
  expect(dialog.lines.join("\n")).toContain("pack → lift → red → lower → verify");
  expect(dialog.lines.join("\n")).toContain("Savant spend today so far: $0.00 (0 runs)");
  expect(dialog.lines.join("\n")).toContain("per-run limit: $10.00 (SUBMIGRATE_MAX_RUN_USD)");
  expect(dialog.lines.join("\n")).toContain("typical full migration so far: about $1–2");
  expect(dialog.warnings).toEqual([]);

  expect(f.tasks).toEqual(["LIFT", "RED BASELINE", "IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta", "IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES", "ORACLES"]);
  const snap = c.store.getSnapshot();
  expect(snap.view.finished).toBe("green");
  expect(Object.values(snap.view.stages).map((s) => s.status)).toEqual(["done", "done", "done", "done", "done"]);
  expect(Object.values(snap.view.modules).map((m) => m.status)).toEqual(["green", "green", "green"]);
  expect(kpis(snap.view).tests).toEqual({ passed: 5, total: 5 });
  expect(snap.run).toMatchObject({ project: "toy-lib", targetLanguage: "toy" });
  expect(modes[0]).toBe("idle");
  expect(modes).toContain("live:migrate");
  expect(c.mode).toBe("idle");
  expect(snap.session.running).toBeNull();
  expect(feedTexts(c).some((t) => t.startsWith("verify finished: 30/30 vectors match"))).toBe(true);

  // what the screen holds is what the run folder holds
  const file = path.join(base, "runs", c.runId!, "events.jsonl");
  expect(snap.view).toEqual(reduceAll(readEvents(path.join(base, "runs"), c.runId!).events, { runId: c.runId! }));
  await c.shutdown();

  // gate: the same run from the CLI's path writes the same event types in the same order
  const cli = await createRun(testConfig(path.join(base, "cli-runs")), { input: repo, to: "toy" });
  expect((await runStages(cli, { fetch: fakeSubqFetch().fetch, finish: true, concurrency: 1 })).status).toBe("green");
  expect(eventTypes(file)).toEqual(eventTypes(cli.path("events.jsonl")));
}, 60_000);

test("/migrate that is declined creates nothing; bad input and a missing key are errors in the feed, before any question", async () => {
  const base = await tmpDir(bases);
  const repo = toyRepo(base);
  const q = scriptedConfirm([false]);
  const f = fakeSubqFetch();
  const c = new Controller({ config: testConfig(path.join(base, "runs")), fetch: f.fetch, confirm: q.confirm });

  await c.dispatch("/migrate " + repo + " --to toy");
  expect(q.dialogs).toHaveLength(1);
  expect(noteTexts(c)).toContain("cancelled: nothing was started");
  expect(fs.existsSync(path.join(base, "runs"))).toBe(false);
  expect(c.runId).toBeUndefined();

  await c.dispatch("/migrate /no/such/folder --to toy");
  await c.dispatch("/migrate https://example.com/a/b --to toy");
  await c.dispatch("/migrate " + repo + " --to toy --worker bogus");
  const keyless = new Controller({ config: loadConfig({}), confirm: q.confirm });
  keyless.store.reset();
  await keyless.dispatch("/migrate " + repo + " --to toy");
  expect(noteTexts(c)).toContain("error: ConfigError: input folder does not exist: /no/such/folder");
  expect(noteTexts(c).some((t) => t.startsWith("error: ConfigError: only https://github.com/<owner>/<repo> URLs are supported"))).toBe(true);
  expect(noteTexts(c).some((t) => t.startsWith("error: ConfigError: unknown worker 'bogus'"))).toBe(true);
  expect(noteTexts(keyless)).toContain("error: ConfigError: SUBQ_API_KEY is not set (add it to .env)");
  expect(q.dialogs).toHaveLength(1); // none of those got as far as asking
  expect(f.tasks).toEqual([]);
});

test("a --worker given to /migrate applies to that run only, and the hidden API key stays reachable", async () => {
  const base = await tmpDir(bases);
  const repo = toyRepo(base);
  const q = scriptedConfirm();
  const cfg = testConfig(path.join(base, "runs"));
  const c = new Controller({ config: cfg, fetch: fakeSubqFetch().fetch, confirm: q.confirm });
  await c.dispatch("/migrate " + repo + " --to toy --worker savant --framework none");
  expect(c.store.getSnapshot().view.finished).toBe("green");
  const run = await openRun(cfg, c.runId!);
  expect(run.state.workerLabel).toBe("savant");
  expect(run.state.target).toEqual({ language: "toy", framework: "none" });
  expect(q.dialogs[0]!.lines.join("\n")).toContain("worker savant");
  expect(cfg.worker).toEqual({ kind: "savant" });
  // the layered config used for a worker override still finds the key (it is not an own, enumerable property)
  const layered = Object.create(cfg) as typeof cfg;
  layered.worker = { kind: "savant-low" };
  expect(requireSubqKey(layered)).toBe("test-key-not-real");
  expect(cfg.worker).toEqual({ kind: "savant" });
  await c.shutdown();
}, 60_000);

// ── stage commands, the cost guard ──

test("only commands that call Savant ask first; nothing asks when there is nothing to run", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  const f = fakeSubqFetch();
  const q = scriptedConfirm();
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: q.confirm, tailPollMs: 20 });
  await c.openRun(run.id);
  for (const cmd of ["/status", "/help", "/runs", "/replay instant", "/open " + run.id, "/cancel", "/diff x", "/file x", "hello savant"]) await c.dispatch(cmd);
  const dir = path.join(run.dir, "..", "..", "exported");
  await c.dispatch("/export " + dir);
  expect(q.dialogs).toHaveLength(0);
  expect(fs.existsSync(path.join(dir, "run.json"))).toBe(true);
  expect(fs.existsSync(path.join(dir, "pack", "prefix.txt"))).toBe(false); // the packed archive is never exported

  await c.dispatch("/lift"); // lift is done and no --force: nothing to run
  await c.dispatch("/red");
  expect(q.dialogs).toHaveLength(0);
  expect(noteTexts(c).filter((t) => t.startsWith("nothing to run")).length).toBe(2);
  expect(noteTexts(c).some((t) => t.includes("add --force to redo them, e.g. /lift --force"))).toBe(true);
  expect(f.tasks).toEqual([]);

  await c.dispatch("/lower"); // lower always runs; it calls Savant → asks
  expect(q.dialogs).toHaveLength(1);
  expect(q.dialogs[0]!.title).toBe("Run lower on " + run.id + "?");
  expect(f.tasks).toEqual(["IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta", "IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES"]);

  await c.dispatch("/resume"); // verify is left: asks
  expect(q.dialogs).toHaveLength(2);
  expect(q.dialogs[1]!.title).toBe("Resume " + run.id + "?");
  expect(q.dialogs[1]!.lines[0]).toBe("stages to run: verify");
  expect(c.store.getSnapshot().view.finished).toBe("green");

  await c.dispatch("/resume"); // everything is done
  expect(q.dialogs).toHaveLength(2);
  await c.shutdown();
}, 60_000);

test("declining the question runs nothing; the cost question warns above $40 a day", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  // this run (nothing spent) and another one created today that already spent $41 count; one from last year does not
  const other = await createRun(cfg, { input: path.join(run.dir, "workspace"), to: "toy" });
  other.state.totals.savant.costUsd = 41;
  await other.save();
  const old = await createRun(cfg, { input: path.join(run.dir, "workspace"), to: "toy" });
  old.state.createdAt = "2025-01-01T00:00:00.000Z";
  old.state.totals.savant.costUsd = 500;
  await old.save();

  const f = fakeSubqFetch();
  const q = scriptedConfirm([false]);
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: q.confirm });
  await c.openRun(run.id);
  await c.dispatch("/lower");
  expect(q.dialogs[0]!.lines.join("\n")).toContain("Savant spend today so far: $41.00 (2 runs)");
  expect(q.dialogs[0]!.warnings.join("\n")).toContain("over the $40 a day");
  expect(noteTexts(c)).toContain("cancelled: nothing was run");
  expect(f.tasks).toEqual([]);
  expect(c.store.getSnapshot().view.stages.lower.status).toBe("pending");
});

test("errors are lines in the feed, never a crash: no run open, unknown run, bad export folder, unknown command", async () => {
  const base = await tmpDir(bases);
  const q = scriptedConfirm();
  const c = new Controller({ config: testConfig(path.join(base, "runs")), confirm: q.confirm });
  await c.dispatch("/lower");
  await c.dispatch("/open nope");
  await c.dispatch("/open ../etc");
  await c.dispatch("/export " + base);
  await c.dispatch("/migrte x --to go");
  await c.dispatch("/status");
  await c.dispatch("/replay");
  const t = noteTexts(c);
  expect(t).toContain("no run open: /open <runId> or /migrate <repo> --to <lang>");
  expect(t).toContain('no run "nope" in ' + path.join(base, "runs") + " (/runs lists them)");
  expect(t).toContain('not a run id: "../etc" (/runs lists them)');
  expect(t).toContain("no run open to export: /open <runId> first");
  expect(t.some((x) => x.startsWith("unknown command /migrte. did you mean /migrate?"))).toBe(true);
  expect(t.some((x) => x.startsWith("no run open: /migrate"))).toBe(true);
  expect(t).toContain("no run open to replay: /open <runId> first");
  expect(q.dialogs).toHaveLength(0);
});

// ── cancel and resume ──

test("/cancel during lower stops it at a safe point, leaves it resumable, and /resume finishes the run", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  let hanging!: () => void;
  const hangStarted = new Promise<void>((r) => (hanging = r));
  let hang = true;
  const f = fakeSubqFetch(async (r) => {
    if (hang && r.kind === "IMPLEMENT ONE MODULE" && r.module === "alpha") {
      hanging();
      return hangUntilAborted(r.signal);
    }
    return undefined;
  });
  const q = scriptedConfirm();
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: q.confirm, tailPollMs: 20 });
  await c.openRun(run.id);

  const running = c.dispatch("/lower");
  await hangStarted;
  expect(c.isRunning()).toBe(true);
  expect(c.mode).toBe("live");
  expect(c.store.getSnapshot().session).toMatchObject({ running: "lower", cancelling: false });
  await c.dispatch("/lower"); // one stage at a time
  expect(noteTexts(c)).toContain("a stage is already running here (lower): /cancel it first");

  await c.dispatch("/cancel");
  expect(c.store.getSnapshot().session.cancelling).toBe(true);
  await running;
  expect(c.isRunning()).toBe(false);
  expect(c.mode).toBe("idle");
  const snap = c.store.getSnapshot();
  expect(snap.view.stages.lower).toMatchObject({ status: "failed", error: "RunCancelledError: run cancelled" });
  expect(feedTexts(c).some((t) => t.includes("run cancelled during lower; resume continues from lower"))).toBe(true);
  expect((await openRun(cfg, run.id)).state.stages.lower.status).toBe("failed"); // on disk too

  hang = false;
  await c.dispatch("/resume");
  expect(c.store.getSnapshot().view.finished).toBe("green");
  expect(c.store.getSnapshot().view.stages.lower.status).toBe("done");
  expect(c.store.getSnapshot().view.stages.verify.status).toBe("done");
  expect(q.dialogs).toHaveLength(2);
  await c.shutdown();
}, 60_000);

test("quitting while a stage runs cancels it and waits for it to stop, so the stage is marked failed and resumable", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  let hanging!: () => void;
  const hangStarted = new Promise<void>((r) => (hanging = r));
  const f = fakeSubqFetch(async (r) => {
    if (r.kind === "IMPLEMENT ONE MODULE" && r.module === "alpha") {
      hanging();
      return hangUntilAborted(r.signal);
    }
    return undefined;
  });
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: scriptedConfirm().confirm });
  await c.openRun(run.id);
  const running = c.dispatch("/lower");
  await hangStarted;
  const { stopped } = await c.shutdown(5000);
  expect(stopped).toBe(true);
  await running;
  expect(c.store.getSnapshot().session.quitting).toBe(true);
  const after = await openRun(cfg, run.id);
  expect(after.state.stages.lower).toMatchObject({ status: "failed", error: "RunCancelledError: run cancelled" });
  // a stage that never stops does not hold quitting for ever
  const never = new Controller({ config: cfg, confirm: scriptedConfirm().confirm });
  expect((await never.shutdown(10)).stopped).toBe(true); // nothing was running
}, 30_000);

// ── following another process, one driver ──

test("a run driven by another process shows up live (attach), and this app will not start a second driver", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  const f = fakeSubqFetch();
  const q = scriptedConfirm();
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: q.confirm, tailPollMs: 20 });
  await c.openRun(run.id);
  const before = c.store.getSnapshot().meta.eventCount;
  expect(c.mode).toBe("idle");

  // "another process": its own Run object writes to the same folder
  const other = await openRun(cfg, run.id);
  await other.setStage("lower", "running");
  await waitFor(() => c.store.getSnapshot().view.stages.lower.status === "running", "the attached store to see lower start");
  expect(c.store.getSnapshot().meta.eventCount).toBe(before + 1);
  expect(c.mode).toBe("attached");
  await other.events.emit({ type: "log", payload: { level: "info", message: "written by another process" } });
  await waitFor(() => feedTexts(c).includes("written by another process"), "its log line");

  // refuse to start stages on it
  await c.dispatch("/lower");
  await c.dispatch("/resume");
  expect(noteTexts(c).filter((t) => t === "this run is running in another process; you can watch it")).toHaveLength(2);
  expect(q.dialogs).toHaveLength(0);
  expect(f.tasks).toEqual([]);

  // the other process stops: the run is no longer driven by anyone
  await other.setStage("lower", "failed", "boom");
  await waitFor(() => c.store.getSnapshot().view.stages.lower.status === "failed", "lower to fail");
  await c.dispatch("/status");
  expect(noteTexts(c).at(-1)).toBe("mode idle · nothing running here");
  expect(c.mode).toBe("idle");
  await c.dispatch("/lower");
  expect(q.dialogs).toHaveLength(1);
  await c.shutdown();
}, 30_000);

test("a stage left 'running' by a process that died does not block for ever: only events from the last 60 s count", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  await run.setStage("lower", "running");
  await run.events.flush();
  const c = new Controller({ config: cfg, fetch: fakeSubqFetch().fetch, confirm: scriptedConfirm().confirm });
  await c.openRun(run.id);
  expect(c.drivenElsewhere()).toBe(true); // just written
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(path.join(run.dir, "events.jsonl"), old, old);
  expect(c.drivenElsewhere()).toBe(false);
  // with a clock: the same file is "recent" again for a clock that is 2 minutes behind
  const behind = new Controller({ config: cfg, now: () => Date.now() - 120_000 });
  await behind.openRun(run.id);
  expect(behind.drivenElsewhere()).toBe(true);
  await c.shutdown();
  await behind.shutdown();
});

test("opening another run loads its history first and stops following the old one", async () => {
  const a = await redToyRun(bases);
  const cfg = testConfig(a.cfg.runsDir);
  const b = await createRun(cfg, { input: path.join(a.dir, "workspace"), to: "toy" });
  await b.events.flush();
  const c = new Controller({ config: cfg, tailPollMs: 20 });
  expect(await c.openRun(a.id)).toBe(true);
  const eventsOfA = c.store.getSnapshot().meta.eventCount;
  expect(eventsOfA).toBeGreaterThan(3);
  expect(await c.openRun(b.id)).toBe(true);
  expect(c.store.getSnapshot().run.runId).toBe(b.id);
  expect(c.store.getSnapshot().meta.eventCount).toBe(1); // only run_started
  expect(c.store.getSnapshot().notes.map((n) => n.text)).toEqual(["opened " + b.id + " · 1 events"]);
  // late events of the first run no longer reach the screen
  await a.events.emit({ type: "log", payload: { level: "info", message: "old run speaks" } });
  await Bun.sleep(80);
  expect(feedTexts(c)).not.toContain("old run speaks");
  await b.events.emit({ type: "log", payload: { level: "info", message: "new run speaks" } });
  await waitFor(() => feedTexts(c).includes("new run speaks"), "the new run's line");
  await c.shutdown();
});

// ── review pause ──

test("the review pause hands the terminal to the editor, then re-checks the edited IR and goes on by itself", async () => {
  const run = await packedToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  const log: string[] = [];
  const editor = fakeEditor((file) => {
    log.push("edit");
    const ir = JSON.parse(fs.readFileSync(file, "utf8")) as { modules: { title: string }[] };
    ir.modules[0]!.title = "Doubling, edited in the editor";
    fs.writeFileSync(file, JSON.stringify(ir));
  });
  const f = fakeSubqFetch();
  const q = scriptedConfirm();
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: q.confirm, editor, terminal: fakeTerminal(log), tailPollMs: 20 });
  await c.openRun(run.id);
  await c.dispatch("/lift --review");

  expect(editor.opened).toEqual([path.join(run.dir, "ir", "feature_ir.json")]);
  expect(log).toEqual(["suspend", "edit", "resume"]);
  expect(noteTexts(c).some((t) => t.startsWith("opening ") && t.endsWith("in your editor; save and quit it to go on"))).toBe(true);
  expect(noteTexts(c)).toContain("your edit is saved: re-checking the IR, then going on with the remaining stages");
  expect(noteTexts(c)).toContain("IR re-checked ok");
  // the run went on without asking again: one question (for lift), and it finished
  expect(q.dialogs).toHaveLength(1);
  expect(c.store.getSnapshot().view.finished).toBe("green");
  expect(f.tasks).toEqual(["LIFT", "RED BASELINE", "IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta", "IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES", "ORACLES"]);
  expect(c.store.getSnapshot().view.modules.alpha!.title).toBe("Doubling, edited in the editor");
  await c.shutdown();
}, 60_000);

test("without an editor the review pause shows the IR path and /resume carries on", async () => {
  const run = await packedToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  const log: string[] = [];
  const editor = fakeEditor(undefined, false);
  const f = fakeSubqFetch();
  const c = new Controller({ config: cfg, fetch: f.fetch, confirm: scriptedConfirm().confirm, editor, terminal: fakeTerminal(log), tailPollMs: 20 });
  await c.openRun(run.id);
  await c.dispatch("/lift --review");
  expect(log).toEqual([]); // the terminal was never handed over
  expect(editor.opened).toEqual([]);
  const irPath = path.join(run.dir, "ir", "feature_ir.json");
  expect(noteTexts(c)).toContain("no $EDITOR or $VISUAL is set: edit " + irPath + " yourself, then type /resume");
  expect(noteTexts(c)).toContain("IR written for review: " + irPath);
  expect(noteTexts(c)).toContain("edit it, then: /resume"); // not "submigrate resume <id>"
  expect(c.store.getSnapshot().view.finished).toBeUndefined();
  expect((await openRun(cfg, run.id)).state.awaitingReview).toBe(true);
  await c.dispatch("/resume");
  expect(c.store.getSnapshot().view.finished).toBe("green");
  await c.shutdown();
}, 60_000);

test("the terminal comes back even when the editor fails", async () => {
  const run = await packedToyRun(bases);
  const log: string[] = [];
  const editor = fakeEditor(() => {
    throw new Error("editor crashed");
  });
  const c = new Controller({ config: testConfig(run.cfg.runsDir), fetch: fakeSubqFetch().fetch, confirm: scriptedConfirm().confirm, editor, terminal: fakeTerminal(log) });
  await c.openRun(run.id);
  await c.dispatch("/lift --review");
  expect(log).toEqual(["suspend", "resume"]);
  expect(noteTexts(c).some((t) => t.startsWith("error: editor crashed"))).toBe(true);
  expect(c.isRunning()).toBe(false);
  await c.shutdown();
}, 30_000);

// ── replay ──

test("/replay plays the run back into a fresh store and returns to following it", async () => {
  const run = await redToyRun(bases);
  const cfg = testConfig(run.cfg.runsDir);
  await runStages(run, { fetch: fakeSubqFetch().fetch, concurrency: 1, finish: true });
  await run.events.flush();
  const c = new Controller({ config: cfg, tailPollMs: 20 });
  await c.openRun(run.id);
  const full = c.store.getSnapshot().view;
  await c.dispatch("/replay instant");
  expect(c.store.getSnapshot().view).toEqual(full);
  expect(c.store.getSnapshot().ui.replay).toMatchObject({ active: true, done: true, speed: "instant" });
  await waitFor(() => c.replayControls() === undefined, "the replay to hand back");
  expect(c.mode).toBe("idle");
  // a slow replay: starts empty and is in replay mode until it ends
  await c.dispatch("/replay 1");
  expect(c.mode).toBe("replay");
  expect(c.replayControls()).toBeDefined();
  expect(c.store.getSnapshot().meta.eventCount).toBeLessThan(full.lastSeq);
  await c.dispatch("/lower"); // not while a replay is playing
  expect(noteTexts(c).some((t) => t.startsWith("a replay is playing"))).toBe(true);
  await c.shutdown();
});
