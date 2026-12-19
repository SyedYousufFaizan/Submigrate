import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FeatureIR, type SavantPurpose } from "@submigrate/schemas";
import { isFixtureTest, readFixtureReport } from "../../src/pipeline/fixtures";
import { lower } from "../../src/pipeline/lower";
import type { SavantSession } from "../../src/pipeline/savant-session";
import type { ToolDef, WorkerClient, WorkerConversation, WorkerSendOptions, WorkerSendResult } from "../../src/providers/workers/types";
import { openRun, type Run } from "../../src/run";
import { module_, packedRun, tmp } from "./m2-helpers";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

// ── the toy language of lower.test.ts, with a runner that also takes the fixture test ──
// The build compiles src/ AND test/ so a broken runner test is a build failure.
const CHECK_JS = String.raw`const fs = require("fs");
let bad = false;
for (const d of ["src", "test"]) {
  for (const f of fs.readdirSync(d)) {
    try { new (require("vm").Script)(fs.readFileSync(d + "/" + f, "utf8")); }
    catch (e) { bad = true; console.log(d + "/" + f + ":1:1: " + e.message); }
  }
}
process.exit(bad ? 1 : 0);
`;

// test/<id>.test.js gets src/<id>.js; the fixture test (submigrate_fixtures) gets every module: { alpha, beta, gamma }.
const RUNTESTS_JS = String.raw`const fs = require("fs");
const all = () => Object.fromEntries(fs.readdirSync("src").map((f) => [f.replace(".js", ""), require("./src/" + f)]));
for (const f of fs.readdirSync("test").sort()) {
  const id = f.replace(".test.js", "");
  let m = {};
  let loadErr;
  try { m = id === "submigrate_fixtures" ? all() : require("./src/" + id + ".js"); } catch (e) { loadErr = e; }
  for (const [name, fn] of Object.entries(require("./test/" + f))) {
    const base = { Package: "toy", Test: name };
    try {
      if (loadErr) throw loadErr;
      fn(m);
      console.log(JSON.stringify({ ...base, Action: "pass" }));
    } catch (e) {
      console.log(JSON.stringify({ ...base, Action: "output", Output: String(e.message) + "\\n" }));
      console.log(JSON.stringify({ ...base, Action: "fail" }));
    }
  }
}
`;

const STUB = "module.exports = {};\n";
const GOOD: Record<string, string> = {
  alpha: "module.exports = { alpha: (x) => x * 2 };\n",
  beta: "module.exports = { beta: (x) => x + 1 };\n",
  gamma: "module.exports = { gamma: (s) => s.toUpperCase() };\n",
};
// Passes the unit test gamma("a") === "A" but fails the fixture case gamma("abc").
const BUGGY_GAMMA = "module.exports = { gamma: (s) => s[0].toUpperCase() };\n";
// Fixes gamma but breaks the unit test alpha(0) === 0.
const BAD_ALPHA = "module.exports = { alpha: (x) => (x === 0 ? 1 : x * 2) };\n";
const BROKEN = "module.exports = {\n";
const TESTS: Record<string, string> = {
  alpha: 'const assert = require("assert");\nmodule.exports = {\n  t_alpha_double(m) { assert.strictEqual(m.alpha(2), 4); },\n  t_alpha_zero(m) { assert.strictEqual(m.alpha(0), 0); },\n};\n',
  beta: 'const assert = require("assert");\nmodule.exports = {\n  t_beta_inc(m) { assert.strictEqual(m.beta(1), 2); },\n  t_beta_neg(m) { assert.strictEqual(m.beta(-1), 0); },\n};\n',
  gamma: 'const assert = require("assert");\nmodule.exports = {\n  t_gamma_up(m) { assert.strictEqual(m.gamma("a"), "A"); },\n};\n',
};
const IDS = ["alpha", "beta", "gamma"];

// The "original project's" fixture file: 4 cases.
const CASES_PATH = "tests/cases.json";
const CASES = {
  cases: [
    { fn: "alpha", arg: 3, expected: 6 },
    { fn: "beta", arg: 1, expected: 2 },
    { fn: "gamma", arg: "abc", expected: "ABC" },
    { fn: "gamma", arg: "x", expected: "X" },
  ],
};

const RUNNER_PATH = "test/submigrate_fixtures.test.js";
/** The runner test Savant writes: reads the copied fixture file, runs every case, writes the report, one test named SubmigrateFixtures. */
const RUNNER = [
  'const fs = require("fs");',
  "module.exports = {",
  "  SubmigrateFixtures(mods) {",
  '    const data = JSON.parse(fs.readFileSync("testdata/fixtures/' + CASES_PATH + '", "utf8"));',
  "    const cases = [];",
  "    for (const c of data.cases) {",
  "      let got;",
  "      try { got = JSON.stringify(mods[c.fn][c.fn](c.arg)); } catch (e) { got = 'error: ' + e.message; }",
  "      const expected = JSON.stringify(c.expected);",
  '      cases.push({ file: "' + CASES_PATH + '", case: c.fn + "(" + JSON.stringify(c.arg) + ")", ok: got === expected, expected, got });',
  "    }",
  '    fs.mkdirSync(".submigrate", { recursive: true });',
  '    fs.writeFileSync(".submigrate/fixture-report.json", JSON.stringify({ cases }));',
  '    const bad = cases.filter((c) => !c.ok);',
  '    if (bad.length) throw new Error(bad.length + " of " + cases.length + " fixture cases fail");',
  "  },",
  "};",
  "",
].join("\n");
/** Passes, but never writes the report. */
const RUNNER_NO_REPORT = 'module.exports = { SubmigrateFixtures() {} };\n';
const RUNNER_BROKEN = "module.exports = {\n";

function toyIr(): FeatureIR {
  const mod = (id: string, dep: string[] = []) => ({
    ...module_(id, dep),
    targetPath: "src/" + id + ".js",
    testPath: "test/" + id + ".test.js",
    testNamePrefix: "t_" + id,
  });
  return FeatureIR.parse({
    projectName: "toy",
    summary: "toy",
    sourceLanguage: "python",
    targetLanguage: "toy",
    packageName: "toy",
    sourceToolchain: { language: "python", oracleFile: "o.py", oracleCmd: "python3 o.py" },
    targetToolchain: {
      language: "toy",
      manifestFiles: { "check.js": CHECK_JS, "runtests.js": RUNTESTS_JS },
      buildCmd: "node check.js",
      testCmd: "node runtests.js",
      testParser: "go-json",
      stubBody: 'throw new Error("todo")',
      oracleFile: "oracle.js",
      oracleCmd: "node oracle.js",
    },
    globalTypes: [],
    modules: [mod("alpha"), mod("beta"), mod("gamma", ["alpha"])],
    equivalenceContract: { operations: [{ name: "go", description: "d", argsSchema: "[]", sourceCall: "go()", targetCall: "go()" }], errorMapping: { source: "s", target: "t" } },
    waves: [["alpha", "beta"], ["gamma"]],
  });
}

/** A run as it looks after lift + red, plus the original's fixture file in the run's source dir. */
async function redRun(): Promise<Run> {
  const base = await tmp("sm-fixtures-");
  bases.push(base);
  const run = await packedRun(base, "toy");
  const ir = toyIr();
  await fs.promises.mkdir(run.path("ir"), { recursive: true });
  await fs.promises.writeFile(run.path("ir", "feature_ir.json"), JSON.stringify(ir));
  await fs.promises.writeFile(run.path("ir", "vectors.json"), "[]");
  for (const [rel, content] of Object.entries(ir.targetToolchain.manifestFiles)) {
    await fs.promises.mkdir(run.path("workspace"), { recursive: true });
    await fs.promises.writeFile(run.path("workspace", rel), content);
  }
  for (const id of IDS) {
    for (const root of ["workspace", "stubs"]) {
      await fs.promises.mkdir(run.path(root, "src"), { recursive: true });
      await fs.promises.mkdir(run.path(root, "test"), { recursive: true });
      await fs.promises.writeFile(run.path(root, "src", id + ".js"), STUB);
      await fs.promises.writeFile(run.path(root, "test", id + ".test.js"), TESTS[id]!);
    }
  }
  const casesFile = path.join(run.state.input.sourceDir, CASES_PATH);
  await fs.promises.mkdir(path.dirname(casesFile), { recursive: true });
  await fs.promises.writeFile(casesFile, JSON.stringify(CASES, null, 1));
  (ir.waves ?? []).forEach((w, i) => w.forEach((id) => void (run.state.modules[id] = { status: "pending", wave: i, attempts: 0, escalations: 0 })));
  await run.save();
  await run.setStage("lift", "done");
  await run.setStage("red", "done");
  return run;
}

// ── fakes ──
/** Every module's worker writes the right code, except the modules named in "override". */
function fakeWorker(override: Record<string, string> = {}) {
  const sent: string[] = [];
  const worker: WorkerClient = {
    label: "fake:worker",
    model: "fake",
    startConversation(system: string, tools: ToolDef[]): WorkerConversation {
      return { provider: "fake", system, tools, messages: [] };
    },
    async send(conv: WorkerConversation, text: string, opts: WorkerSendOptions): Promise<WorkerSendResult> {
      const id = /# Work order: module (\w+)/.exec(text)![1]!;
      sent.push(id);
      const r = await opts.onTool("write_file", { path: "src/" + id + ".js", content: override[id] ?? GOOD[id]! });
      if (r.isError) throw new Error("write_file failed: " + r.content);
      conv.messages.push({ role: "user", content: text }, { role: "assistant", content: "DONE: " + id });
      return { finalText: "DONE: wrote " + id, usage: { input: 1, output: 1 }, turns: 1, stopReason: "end", costUsd: 0 };
    },
  };
  return { worker, sent };
}

const record = (purpose: SavantPurpose, n: number, text: string) => ({
  n,
  purpose,
  cacheKey: "k",
  effort: "high" as const,
  maxTokens: 1000,
  taskText: "",
  responseText: text,
  usage: null,
  costUsd: 0,
  ttftMs: null,
  durationMs: 1,
  startedAt: new Date().toISOString(),
  requestBytes: 1,
});

/** A Savant that answers "fixtures" and "fixture-fix" calls by purpose (n counts calls of that purpose, from 1). */
function fxSession(fixtures: (n: number, task: string) => string, fix: (n: number, task: string) => string = () => "I could not find a fix.") {
  const calls: { purpose: string; task: string; n: number; effort?: string }[] = [];
  const counts = new Map<string, number>();
  const session: SavantSession = {
    prefix: { text: "prefix", estTokens: 10, cacheKey: "k" },
    async call(purpose, task, opts) {
      const n = (counts.get(purpose) ?? 0) + 1;
      counts.set(purpose, n);
      calls.push({ purpose, task, n, effort: opts?.effort });
      const text = purpose === "fixtures" ? fixtures(n, task) : purpose === "fixture-fix" ? fix(n, task) : "unused";
      return { text, record: record(purpose, calls.length, text), warm: false, rawUsage: null };
    },
  };
  return { session, calls, of: (p: string) => calls.filter((c) => c.purpose === p) };
}

const file = (p: string, c: string): string => "=== FILE: " + p + " ===\n" + c.trimEnd() + "\n=== END FILE ===\n";
const listing = (runner: string = RUNNER): string => "The original runs these case files.\nFIXTURES: " + CASES_PATH + "\n" + file(RUNNER_PATH, runner);

type Ev = { type: string; payload: Record<string, unknown> };
const events = async (run: Run) => (await run.events.readAll()) as Ev[];
const ofType = (evs: Ev[], type: string) => evs.filter((e) => e.type === type).map((e) => e.payload);
const logs = (evs: Ev[], level?: string) => ofType(evs, "log").filter((p) => !level || p.level === level).map((p) => String(p.message));
const readWs = (run: Run, rel: string) => fs.promises.readFile(run.path("workspace", rel), "utf8");
const exists = (run: Run, rel: string) => fs.existsSync(run.path("workspace", rel));
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;

const lowerWith = (run: Run, worker: WorkerClient, session: SavantSession) => lower(run, { worker, session, concurrency: 2 });

// ── 1: setup + polish happy path ──
test("setup + polish: one fixture case fails, fixture-fix repairs the module and everything ends green", async () => {
  const run = await redRun();
  const { worker } = fakeWorker({ gamma: BUGGY_GAMMA });
  const fx = fxSession(() => listing(), () => file("src/gamma.js", GOOD.gamma!) + "DONE: gamma upper-cases the whole string.\n");
  const res = await lowerWith(run, worker, fx.session);

  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 6, passed: 6, failed: 0 }); // 5 unit tests + the one SubmigrateFixtures test
  expect(fx.calls.map((c) => c.purpose)).toEqual(["fixtures", "fixture-fix"]);
  expect(fx.of("fixtures")[0]!.task).toContain("TASK: ORIGINAL TEST FIXTURES");
  expect(fx.of("fixtures")[0]!.task).toContain("s[0].toUpperCase()"); // the migrated module files are in the task
  const fixTask = fx.of("fixture-fix")[0]!.task;
  expect(fixTask).toContain("TASK: FIXTURE FIX");
  expect(fixTask).toContain("1 of 4"); // 1 failing of 4
  expect(fixTask).toContain("gamma(\\\"abc\\\")");
  expect(fixTask).toContain(RUNNER_PATH);

  // the fixture file was copied; the runner test and the module fix are in the workspace
  expect(await readWs(run, "testdata/fixtures/" + CASES_PATH)).toBe(fs.readFileSync(path.join(run.state.input.sourceDir, CASES_PATH), "utf8"));
  expect(await readWs(run, RUNNER_PATH)).toBe(RUNNER);
  expect(await readWs(run, "src/gamma.js")).toBe(GOOD.gamma!.trimEnd() + "\n");
  expect(readFixtureReport(run.path("workspace"))).toMatchObject({ total: 4, passed: 4, failed: 0 });

  const manifest = readJson(run.path("ir", "fixtures.json"));
  expect(manifest).toMatchObject({ status: "ready", files: [CASES_PATH], testPath: RUNNER_PATH });
  expect(readJson(run.path("reports", "fixtures.json"))).toMatchObject({ total: 4, passed: 4, failed: 0, files: [CASES_PATH], failing: [] });

  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 4, total: 4 });
  expect(again.state.totals.tests).toEqual({ passed: 6, failed: 0, total: 6 });
  expect(again.state.stages.lower.status).toBe("done");
  for (const id of IDS) expect(again.state.modules[id]!.status).toBe("green");

  const evs = await events(again);
  const esc = ofType(evs, "escalation");
  expect(esc.length).toBe(1);
  expect(esc[0]).toMatchObject({ filesChanged: ["src/gamma.js"] });
  expect(String(esc[0]!.reason)).toContain("3 → 4 of 4");
  expect(ofType(evs, "files_written").some((p) => p.by === "savant" && (p.paths as string[]).includes(RUNNER_PATH))).toBe(true);
  expect(ofType(evs, "files_written").some((p) => p.by === "savant" && (p.paths as string[]).includes("src/gamma.js"))).toBe(true);
  const info = logs(evs);
  expect(info.some((m) => m.includes("copied 1 original fixture file(s)"))).toBe(true);
  expect(info.some((m) => m.includes("runner test " + RUNNER_PATH + " checks 4 original cases"))).toBe(true);
  expect(info.some((m) => m.includes("3/4 original cases pass"))).toBe(true);
  expect(info.some((m) => m.includes("kept Savant's fix — 4/4"))).toBe(true);
  expect(logs(evs, "warn").some((m) => m.includes("reverted"))).toBe(false);
});

test("polish: when the migrated code already passes every fixture case there is no fixture-fix call", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing());
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(res.status).toBe("green");
  expect(fx.calls.map((c) => c.purpose)).toEqual(["fixtures"]);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 4, total: 4 });
  expect(ofType(await events(again), "escalation").length).toBe(0);
});

// ── 2: a fix that does not help is reverted ──
test("revert: a fixture fix that breaks a unit test is undone (both module files restored) and the warning says so", async () => {
  const run = await redRun();
  // gamma gets fixed (fixture 3 → 4) but alpha(0) breaks a unit test
  const fx = fxSession(() => listing(), () => file("src/gamma.js", GOOD.gamma!) + file("src/alpha.js", BAD_ALPHA));
  const res = await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);

  expect(fx.of("fixture-fix").length).toBe(2); // FIXTURE_FIX_ROUNDS
  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  expect(await readWs(run, "src/alpha.js")).toBe(GOOD.alpha!);
  const evs = await events(run);
  const warns = logs(evs, "warn");
  expect(warns.filter((m) => m.includes("reverted Savant's fix (fewer unit tests passed)")).length).toBe(2);
  expect(ofType(evs, "escalation").length).toBe(0);
  expect(ofType(evs, "files_written").some((p) => p.by === "savant" && (p.paths as string[]).join() === "src/gamma.js,src/alpha.js")).toBe(true);

  expect(readJson(run.path("reports", "fixtures.json"))).toMatchObject({ total: 4, passed: 3, failed: 1 });
  expect((readJson(run.path("reports", "fixtures.json")).failing as { case: string }[]).map((c) => c.case)).toEqual(['gamma("abc")']);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 3, total: 4 });
  expect(res.status).toBe("partial"); // the fixture test still fails
  expect(res.summary).toMatchObject({ total: 6, passed: 5, failed: 1 });
});

test("revert: a fix that makes no more fixture cases pass is undone", async () => {
  const run = await redRun();
  const stillBuggy = BUGGY_GAMMA + "// tried something\n";
  const fx = fxSession(() => listing(), () => file("src/gamma.js", stillBuggy));
  const res = await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);

  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  expect(logs(await events(run), "warn").some((m) => m.includes("reverted Savant's fix (no more fixture cases passed)"))).toBe(true);
  expect(res.status).toBe("partial");
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 3, total: 4 });
});

test("revert: a fix that does not compile is undone and the project builds again", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing(), () => file("src/gamma.js", BROKEN));
  const res = await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);

  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  const evs = await events(run);
  expect(logs(evs, "warn").some((m) => m.includes("reverted Savant's fix (the build broke)"))).toBe(true);
  expect(res.summary).toMatchObject({ total: 6, passed: 5, failed: 1 }); // the final build works
  expect(readFixtureReport(run.path("workspace"))).toMatchObject({ total: 4, passed: 3 });
});

// ── 3: no fixtures ──
test("FIXTURES: NONE records status none, copies nothing and the stage is still green", async () => {
  const run = await redRun();
  const fx = fxSession(() => "FIXTURES: NONE\n");
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 5, passed: 5, failed: 0 });
  expect(fx.calls.map((c) => c.purpose)).toEqual(["fixtures"]);
  expect(readJson(run.path("ir", "fixtures.json"))).toMatchObject({ status: "none", files: [] });
  expect(exists(run, "testdata")).toBe(false);
  expect(exists(run, RUNNER_PATH)).toBe(false);
  expect(exists(run, ".submigrate")).toBe(false);
  expect(fs.existsSync(run.path("reports", "fixtures.json"))).toBe(false);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toBeUndefined();
  expect(logs(await events(again)).some((m) => m.includes("no data-driven test fixtures"))).toBe(true);
});

test("an answer that lists no fixture files at all is treated as none", async () => {
  const run = await redRun();
  const fx = fxSession(() => "I looked but cannot say.");
  const res = await lowerWith(run, fakeWorker().worker, fx.session);
  expect(res.status).toBe("green");
  expect(readJson(run.path("ir", "fixtures.json")).status).toBe("none");
  expect(logs(await events(run), "info").some((m) => m.includes("Savant listed no fixture files"))).toBe(true);
});

// ── 4: setup heals or gives up ──
test("a runner test that never builds: after 2 setup rounds fixtures are disabled, files removed, the project still builds", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing(RUNNER_BROKEN));
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(fx.of("fixtures").length).toBe(2); // SETUP_ROUNDS
  expect(fx.of("fixtures")[0]!.task).not.toContain("Your previous fixture test");
  expect(fx.of("fixtures")[1]!.task).toContain("Your previous fixture test did not build or crashed");
  expect(fx.of("fixtures")[1]!.task).toContain(RUNNER_PATH + ":1:1"); // the build error is sent back
  expect(fx.of("fixture-fix").length).toBe(0);

  const manifest = readJson(run.path("ir", "fixtures.json"));
  expect(manifest.status).toBe("disabled");
  expect(String(manifest.reason)).toContain("could not be made to work");
  expect(exists(run, RUNNER_PATH)).toBe(false);
  expect(exists(run, "testdata/fixtures")).toBe(false);
  expect(exists(run, ".submigrate/fixture-report.json")).toBe(false);
  for (const id of IDS) expect(await readWs(run, "src/" + id + ".js")).toBe(GOOD[id]!);

  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 5, passed: 5, failed: 0 });
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lower.status).toBe("done");
  expect(again.state.totals.fixtures).toBeUndefined();
  const warns = logs(await events(again), "warn");
  expect(warns.some((m) => m.includes("does not build; asking Savant to fix it"))).toBe(true);
  expect(warns.some((m) => m.includes("does not build") && !m.includes("asking Savant"))).toBe(true);
});

test("setup heals: a runner test that does not build is fixed in round 2 and the fixtures become ready", async () => {
  const run = await redRun();
  const fx = fxSession((n) => (n === 1 ? listing(RUNNER_BROKEN) : listing()));
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(fx.of("fixtures").length).toBe(2);
  expect(readJson(run.path("ir", "fixtures.json"))).toMatchObject({ status: "ready", testPath: RUNNER_PATH, files: [CASES_PATH] });
  expect(await readWs(run, RUNNER_PATH)).toBe(RUNNER);
  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 6, passed: 6 });
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 4, total: 4 });
});

test("setup heals: a runner test that passes without writing the report is sent back, then fixed", async () => {
  const run = await redRun();
  const fx = fxSession((n) => (n === 1 ? listing(RUNNER_NO_REPORT) : listing()));
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(fx.of("fixtures")[1]!.task).toContain("was missing, unreadable or empty");
  expect(readJson(run.path("ir", "fixtures.json")).status).toBe("ready");
  expect(res.status).toBe("green");
});

test("a listed fixture file that does not exist is skipped and, with nothing copied, fixtures are disabled", async () => {
  const run = await redRun();
  const fx = fxSession(() => "FIXTURES: tests/missing.json\n" + file(RUNNER_PATH, RUNNER));
  const res = await lowerWith(run, fakeWorker().worker, fx.session);

  expect(readJson(run.path("ir", "fixtures.json")).status).toBe("disabled");
  expect(fx.of("fixtures").length).toBe(1);
  expect(exists(run, RUNNER_PATH)).toBe(false);
  expect(res.status).toBe("green");
  expect(logs(await events(run), "warn").some((m) => m.includes("could not copy tests/missing.json"))).toBe(true);
});

// ── 5: reuse ──
test("a second lower() reuses ir/fixtures.json: no new fixtures call, same manifest", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing(), () => file("src/gamma.js", GOOD.gamma!));
  await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);
  const manifestText = fs.readFileSync(run.path("ir", "fixtures.json"), "utf8");
  expect(fx.of("fixtures").length).toBe(1);

  const reopened = await openRun(run.cfg, run.id);
  const second = fxSession(() => "FIXTURES: NONE\n");
  const w2 = fakeWorker();
  const res = await lowerWith(reopened, w2.worker, second.session);

  expect(second.calls.length).toBe(0); // fixtures reused, 4/4 already pass so no fix either
  expect(w2.sent.length).toBe(0);
  expect(fs.readFileSync(run.path("ir", "fixtures.json"), "utf8")).toBe(manifestText);
  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 6, passed: 6 });
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.fixtures).toEqual({ passed: 4, total: 4 });
});

test("a disabled manifest is reused too: the second run does not ask Savant again and skips the fixtures", async () => {
  const run = await redRun();
  await lowerWith(run, fakeWorker().worker, fxSession(() => listing(RUNNER_BROKEN)).session);
  expect(readJson(run.path("ir", "fixtures.json")).status).toBe("disabled");

  const second = fxSession(() => listing());
  const res = await lowerWith(await openRun(run.cfg, run.id), fakeWorker().worker, second.session);
  expect(second.calls.length).toBe(0);
  expect(res.status).toBe("green");
  expect(res.summary.total).toBe(5);
  expect(exists(run, RUNNER_PATH)).toBe(false);
});

test("opts.fixtures === false skips the phase completely", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing());
  const res = await lower(run, { worker: fakeWorker().worker, session: fx.session, concurrency: 2, fixtures: false });
  expect(res.status).toBe("green");
  expect(fx.calls.length).toBe(0);
  expect(fs.existsSync(run.path("ir", "fixtures.json"))).toBe(false);
});

// ── 6: only module files may change ──
test("fixture-fix FILE blocks for tests, fixtures and paths outside the project are ignored; the module block is applied", async () => {
  const run = await redRun();
  const answer =
    file("test/alpha.test.js", "module.exports = {};") +
    file(RUNNER_PATH, "module.exports = {};") +
    file("testdata/fixtures/" + CASES_PATH, "{}") +
    file("../evil.js", "x") +
    file("src/gamma.js", GOOD.gamma!);
  const fx = fxSession(() => listing(), () => answer);
  const res = await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);

  expect(res.status).toBe("green");
  expect(await readWs(run, "test/alpha.test.js")).toBe(TESTS.alpha!);
  expect(await readWs(run, RUNNER_PATH)).toBe(RUNNER);
  expect(await readWs(run, "testdata/fixtures/" + CASES_PATH)).toBe(fs.readFileSync(path.join(run.state.input.sourceDir, CASES_PATH), "utf8"));
  expect(fs.existsSync(run.path("evil.js"))).toBe(false);
  expect(fs.existsSync(path.join(path.dirname(run.path("workspace")), "evil.js"))).toBe(false);
  const evs = await events(run);
  const warns = logs(evs, "warn");
  // "../evil.js" is already rejected by parseFileBlocks, so it never reaches the module check
  for (const p of ["test/alpha.test.js", RUNNER_PATH, "testdata/fixtures/" + CASES_PATH]) {
    expect(warns.some((m) => m.includes("ignored FILE block " + p + " (only module files may change)"))).toBe(true);
  }
  expect(ofType(evs, "escalation")[0]).toMatchObject({ filesChanged: ["src/gamma.js"] });
  expect(fx.of("fixture-fix").length).toBe(1); // 4/4 after round 1
});

test("a fixture-fix answer with only non-module files changes nothing and is not reported as a revert", async () => {
  const run = await redRun();
  const fx = fxSession(() => listing(), () => file("test/gamma.test.js", "module.exports = {};"));
  const res = await lowerWith(run, fakeWorker({ gamma: BUGGY_GAMMA }).worker, fx.session);

  expect(fx.of("fixture-fix").length).toBe(2);
  expect(await readWs(run, "test/gamma.test.js")).toBe(TESTS.gamma!);
  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  const warns = logs(await events(run), "warn");
  expect(warns.filter((m) => m.includes("Savant returned no file changes")).length).toBe(2);
  expect(warns.some((m) => m.includes("reverted"))).toBe(false);
  expect(fx.of("fixture-fix").map((c) => c.effort)).toEqual(["low", "high"]);
  expect(res.status).toBe("partial");
  expect((await openRun(run.cfg, run.id)).state.totals.fixtures).toEqual({ passed: 3, total: 4 });
});

// ── unit tests: readFixtureReport, isFixtureTest ──
function reportDir(content?: string): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "sm-fxreport-"));
  bases.push(ws);
  if (content !== undefined) {
    fs.mkdirSync(path.join(ws, ".submigrate"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".submigrate", "fixture-report.json"), content);
  }
  return ws;
}

test("readFixtureReport: totals, per-file counts and the failing cases", () => {
  const ws = reportDir(
    JSON.stringify({
      cases: [
        { file: "a.json", case: "one", ok: true, expected: "1", got: "1" },
        { file: "a.json", case: "two", ok: false, expected: "2", got: "3" },
        { file: "b.json", case: "three", ok: true, expected: "x", got: "x" },
        { file: "b.json", case: "four", ok: false, expected: { n: 1 }, got: null },
      ],
    }),
  );
  const rep = readFixtureReport(ws)!;
  expect(rep.total).toBe(4);
  expect(rep.passed).toBe(2);
  expect(rep.failed).toBe(2);
  expect(rep.byFile).toEqual({ "a.json": { passed: 1, total: 2 }, "b.json": { passed: 1, total: 2 } });
  expect(rep.failing.map((c) => c.case)).toEqual(["two", "four"]);
  expect(rep.failing[0]).toEqual({ file: "a.json", case: "two", ok: false, expected: "2", got: "3" });
  expect(rep.failing[1]).toMatchObject({ expected: '{"n":1}', got: "" }); // objects are JSON-encoded, null/undefined become ""
});

test("readFixtureReport: missing, unreadable or malformed reports give undefined", () => {
  expect(readFixtureReport(reportDir())).toBeUndefined(); // no file
  expect(readFixtureReport(reportDir("{not json"))).toBeUndefined();
  expect(readFixtureReport(reportDir("null"))).toBeUndefined();
  expect(readFixtureReport(reportDir("[1,2]"))).toBeUndefined();
  expect(readFixtureReport(reportDir('{"cases":"nope"}'))).toBeUndefined();
  expect(readFixtureReport(reportDir("{}"))).toBeUndefined();
});

test("readFixtureReport: an empty case list is a report with 0 cases; junk entries are skipped; ok must be exactly true; long text is cut", () => {
  expect(readFixtureReport(reportDir('{"cases":[]}'))).toEqual({ total: 0, passed: 0, failed: 0, byFile: {}, failing: [] });
  const long = "x".repeat(600);
  const rep = readFixtureReport(reportDir(JSON.stringify({ cases: [null, 5, "s", { ok: "true" }, { file: "f", case: "c", ok: true, expected: long, got: "" }] })))!;
  expect(rep.total).toBe(2); // only the two objects count
  expect(rep.passed).toBe(1);
  expect(rep.failing).toEqual([{ file: "?", case: "", ok: false, expected: "", got: "" }]); // "true" (a string) is not ok; missing file becomes "?"
  expect(rep.byFile["f"]).toEqual({ passed: 1, total: 1 });
  const cut = readFixtureReport(reportDir(JSON.stringify({ cases: [{ file: "f", case: "c", ok: false, expected: long, got: "y" }] })))!;
  expect(cut.failing[0]!.expected.length).toBe(501);
  expect(cut.failing[0]!.expected.endsWith("…")).toBe(true);
});

test("isFixtureTest: matches the SubmigrateFixtures test in every language's spelling, nothing else", () => {
  for (const name of ["SubmigrateFixtures", "TestSubmigrateFixtures", "test_submigrate_fixtures", "submigrate_fixtures", "tests/fixtures.test.ts::SubmigrateFixtures", "TestSubmigrateFixtures/sub"]) {
    expect(isFixtureTest(name)).toBe(true);
  }
  for (const name of ["", "TestFixtures", "TestSubmigrate", "t_alpha_double", "test_fixtures_basic", "Submigrate"]) {
    expect(isFixtureTest(name)).toBe(false);
  }
});
