import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { EquivalenceReport, FeatureIR, type SavantPurpose } from "@submigrate/schemas";
import { verify, VerifyError } from "../../src/pipeline/verify";
import type { SavantSession } from "../../src/pipeline/savant-session";
import { openRun, type Run } from "../../src/run";
import { module_, packedRun, tmp } from "./m2-helpers";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

// ── the toy language of lower.test.ts: "node" builds, tests and oracles, no Python or Go needed ──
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

const RUNTESTS_JS = String.raw`const fs = require("fs");
for (const f of fs.readdirSync("test").sort()) {
  const id = f.replace(".test.js", "");
  let m = {};
  let loadErr;
  try { m = require("./src/" + id + ".js"); } catch (e) { loadErr = e; }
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

const GOOD: Record<string, string> = {
  alpha: "module.exports = { alpha: (x) => x * 2 };\n",
  beta: "module.exports = { beta: (x) => x + 1 };\n",
  gamma: "module.exports = { gamma: (s) => s.toUpperCase() };\n",
};
// Passes the unit test gamma("a") === "A" but is wrong for gamma("abc").
const BUGGY_GAMMA = "module.exports = { gamma: (s) => s[0].toUpperCase() };\n";
// Fixes gamma (as GOOD) but breaks the unit test alpha(0) === 0.
const BAD_ALPHA = "module.exports = { alpha: (x) => (x === 0 ? 1 : x * 2) };\n";
const TESTS: Record<string, string> = {
  alpha: 'const assert = require("assert");\nmodule.exports = {\n  t_alpha_double(m) { assert.strictEqual(m.alpha(2), 4); },\n  t_alpha_zero(m) { assert.strictEqual(m.alpha(0), 0); },\n};\n',
  beta: 'const assert = require("assert");\nmodule.exports = {\n  t_beta_inc(m) { assert.strictEqual(m.beta(1), 2); },\n  t_beta_neg(m) { assert.strictEqual(m.beta(-1), 0); },\n};\n',
  gamma: 'const assert = require("assert");\nmodule.exports = {\n  t_gamma_up(m) { assert.strictEqual(m.gamma("a"), "A"); },\n};\n',
};
const IDS = ["alpha", "beta", "gamma"];

const SRC_ORACLE_FILE = "submigrate_oracle_source.js";
const SRC_ORACLE_REL = "oracle/" + SRC_ORACLE_FILE;
const TGT_ORACLE_REL = "oracle.js";

/** An oracle program: the original's (impl written inline) or the migrated one (requires src/<op>.js). category = what a failure is called. */
function oracleProgram(kind: "source" | "target", category = "type"): string {
  const impl =
    kind === "source"
      ? [
          'const need = (x, t) => { if (typeof x !== t) throw new TypeError("need " + t); return x; };',
          "const impl = { alpha: (x) => need(x, \"number\") * 2, beta: (x) => need(x, \"number\") + 1, gamma: (s) => need(s, \"string\").toUpperCase() };",
        ]
      : [
          'const impl = { alpha: (x) => require("./src/alpha.js").alpha(x), beta: (x) => require("./src/beta.js").beta(x), gamma: (s) => require("./src/gamma.js").gamma(s) };',
        ];
  return [
    'let input = "";',
    'process.stdin.on("data", (d) => (input += d));',
    'process.stdin.on("end", () => {',
    "  const { iterations, vectors } = JSON.parse(input);",
    ...impl.map((l) => "  " + l),
    "  const once = () => vectors.map((v) => {",
    "    try { return { id: v.id, ok: true, value: impl[v.op](...v.args) }; }",
    '    catch (e) { return { id: v.id, ok: false, errorCategory: "' + category + '", errorMessage: String(e.message) }; }',
    "  });",
    "  const t0 = process.hrtime.bigint();",
    "  let results = [];",
    "  for (let i = 0; i < iterations; i++) results = once();",
    "  const elapsedMs = Math.max(Number(process.hrtime.bigint() - t0) / 1e6, 0.001);",
    "  console.log(JSON.stringify({ results, iterations, elapsedMs }));",
    "});",
    "",
  ].join("\n");
}
const BROKEN_ORACLE = "console.log(\"not json at all\");\nprocess.exit(3);\n";

const file = (p: string, c: string): string => "=== FILE: " + p + " ===\n" + c.trimEnd() + "\n=== END FILE ===\n";
const bothOracles = (srcCat = "type", tgtCat = "type"): string => "Here are the oracle programs.\n" + file(SRC_ORACLE_REL, oracleProgram("source", srcCat)) + file(TGT_ORACLE_REL, oracleProgram("target", tgtCat));

// 4 vectors: v1..v3 ok values, v4 an error (gamma of a number).
const VECTORS = [
  { id: "v1", op: "alpha", args: [3], why: "double" },
  { id: "v2", op: "beta", args: [1], why: "inc" },
  { id: "v3", op: "gamma", args: ["abc"], why: "upper" },
  { id: "v4", op: "gamma", args: [5], why: "wrong type is an error" },
];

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
    sourceToolchain: { language: "python", oracleFile: SRC_ORACLE_FILE, oracleCmd: "node " + SRC_ORACLE_FILE },
    targetToolchain: {
      language: "toy",
      manifestFiles: { "check.js": CHECK_JS, "runtests.js": RUNTESTS_JS },
      buildCmd: "node check.js",
      testCmd: "node runtests.js",
      testParser: "go-json",
      stubBody: 'throw new Error("todo")',
      oracleFile: TGT_ORACLE_REL,
      oracleCmd: "node " + TGT_ORACLE_REL,
    },
    globalTypes: [],
    modules: [mod("alpha"), mod("beta"), mod("gamma", ["alpha"])],
    equivalenceContract: { operations: [{ name: "alpha", description: "d", argsSchema: "[number]", sourceCall: "alpha(x)", targetCall: "alpha(x)" }], errorMapping: { source: "TypeError", target: "TypeError" } },
    waves: [["alpha", "beta"], ["gamma"]],
  });
}

/** A run as it looks after lift, red and lower: a built workspace with the given module code, IR and vectors on disk. */
async function lowerRun(code: Record<string, string> = GOOD, lowerDone = true): Promise<Run> {
  const base = await tmp("sm-verify-");
  bases.push(base);
  const run = await packedRun(base, "toy");
  const ir = toyIr();
  await fs.promises.mkdir(run.path("ir"), { recursive: true });
  await fs.promises.writeFile(run.path("ir", "feature_ir.json"), JSON.stringify(ir));
  await fs.promises.writeFile(run.path("ir", "vectors.json"), JSON.stringify(VECTORS));
  for (const [rel, content] of Object.entries(ir.targetToolchain.manifestFiles)) {
    await fs.promises.mkdir(run.path("workspace"), { recursive: true });
    await fs.promises.writeFile(run.path("workspace", rel), content);
  }
  await fs.promises.mkdir(run.path("workspace", "src"), { recursive: true });
  await fs.promises.mkdir(run.path("workspace", "test"), { recursive: true });
  for (const id of IDS) {
    await fs.promises.writeFile(run.path("workspace", "src", id + ".js"), code[id] ?? GOOD[id]!);
    await fs.promises.writeFile(run.path("workspace", "test", id + ".test.js"), TESTS[id]!);
  }
  (ir.waves ?? []).forEach((w, i) => w.forEach((id) => void (run.state.modules[id] = { status: "green", wave: i, attempts: 1, escalations: 0 })));
  await run.save();
  await run.setStage("lift", "done");
  await run.setStage("red", "done");
  if (lowerDone) await run.setStage("lower", "done");
  return run;
}

// ── fake Savant: answers by purpose; n counts the calls of that purpose, from 1 ──
type Answer = (n: number, task: string) => string;
function vSession(answers: Partial<Record<SavantPurpose, Answer>>) {
  const calls: { purpose: string; task: string; n: number; effort?: string }[] = [];
  const counts = new Map<string, number>();
  const session: SavantSession = {
    prefix: { text: "prefix", estTokens: 10, cacheKey: "k" },
    async call(purpose, task, opts) {
      const n = (counts.get(purpose) ?? 0) + 1;
      counts.set(purpose, n);
      calls.push({ purpose, task, n, effort: opts?.effort });
      const text = answers[purpose]?.(n, task) ?? "I have no answer.";
      return {
        text,
        warm: false,
        rawUsage: null,
        record: {
          n: calls.length, purpose, cacheKey: "k", effort: "low" as const, maxTokens: 1000, taskText: "", responseText: text,
          usage: null, costUsd: 0, ttftMs: null, durationMs: 1, startedAt: new Date().toISOString(), requestBytes: 1,
        },
      };
    },
  };
  return { session, calls, of: (p: string) => calls.filter((c) => c.purpose === p) };
}

type Ev = { type: string; payload: Record<string, unknown> };
const events = async (run: Run) => (await run.events.readAll()) as Ev[];
const ofType = (evs: Ev[], type: string) => evs.filter((e) => e.type === type).map((e) => e.payload);
const logs = (evs: Ev[], level?: string) => ofType(evs, "log").filter((p) => !level || p.level === level).map((p) => String(p.message));
const readWs = (run: Run, rel: string) => fs.promises.readFile(run.path("workspace", rel), "utf8");
const readReport = (run: Run) => JSON.parse(fs.readFileSync(run.path("reports", "equivalence_report.json"), "utf8")) as unknown;

/** Every file and folder under a directory, as a sorted list with sizes (to prove nothing was written there). */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(r);
      else out.push(r + ":" + fs.statSync(path.join(dir, r)).size);
    }
  };
  walk("");
  return out.sort();
}

// ── (a) the happy path ──
test("(a) every vector matches: report validates, parity 100, timing, totals, event, oracle in runs/<id>/oracle/ and not in the source repo", async () => {
  const run = await lowerRun();
  const sourceBefore = snapshot(run.state.input.sourceDir);
  const fx = vSession({ oracles: () => bothOracles() });
  const res = await verify(run, { session: fx.session, iterations: 5 });

  expect(res.status).toBe("green");
  expect(fx.calls.map((c) => c.purpose)).toEqual(["oracles"]);
  const task = fx.of("oracles")[0]!.task;
  expect(task).toContain("src/gamma.js"); // the migrated module files are in the task

  const report = EquivalenceReport.parse(readReport(run));
  expect(report).toMatchObject({ runId: run.id, pair: "python → toy", vectors: 4, matched: 4, parityPct: 100, fixRounds: 0, mismatches: [] });
  expect(report.timing.method).toBe("in-process");
  expect(report.timing.iterations).toBe(5);
  expect(report.timing.sourceMs).toBeGreaterThan(0);
  expect(report.timing.targetMs).toBeGreaterThan(0);
  expect(report.timing.speedupX).toBeGreaterThan(0);
  expect(res.report).toEqual(report);

  // the source oracle lives in the run folder, the target oracle in the workspace
  expect(fs.readFileSync(run.path("oracle", SRC_ORACLE_FILE), "utf8")).toBe(oracleProgram("source").trimEnd() + "\n");
  expect(await readWs(run, TGT_ORACLE_REL)).toBe(oracleProgram("target").trimEnd() + "\n");
  expect(fs.existsSync(path.join(run.state.input.sourceDir, SRC_ORACLE_FILE))).toBe(false);
  expect(fs.existsSync(path.join(run.state.input.sourceDir, "oracle"))).toBe(false);
  expect(snapshot(run.state.input.sourceDir)).toEqual(sourceBefore);

  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.verify.status).toBe("done");
  expect(again.state.totals.parity).toEqual({ matched: 4, total: 4 });
  expect(again.state.totals.speedupX).toBe(report.timing.speedupX);

  const evs = await events(again);
  const eq = ofType(evs, "equivalence_result");
  expect(eq).toHaveLength(1);
  expect(eq[0]).toMatchObject({ round: 0, vectors: 4, matched: 4, parityPct: 100 });
  expect(Number(eq[0]!.sourceMs)).toBeGreaterThan(0);
  expect(Number(eq[0]!.targetMs)).toBeGreaterThan(0);
  expect(ofType(evs, "escalation")).toHaveLength(0);
  expect(ofType(evs, "files_written").some((p) => p.by === "savant" && (p.paths as string[]).join() === SRC_ORACLE_REL + "," + TGT_ORACLE_REL)).toBe(true);
  expect(ofType(evs, "build_result").some((p) => p.phase === "verify" && p.ok === true)).toBe(true);
});

// ── (b) heal ──
test("(b) a broken target oracle: one oracle-heal call fixes it", async () => {
  const run = await lowerRun();
  const fx = vSession({
    oracles: () => file(SRC_ORACLE_REL, oracleProgram("source")) + file(TGT_ORACLE_REL, BROKEN_ORACLE),
    "oracle-heal": () => file(TGT_ORACLE_REL, oracleProgram("target")),
  });
  const res = await verify(run, { session: fx.session, iterations: 2 });

  expect(res.status).toBe("green");
  expect(fx.calls.map((c) => c.purpose)).toEqual(["oracles", "oracle-heal"]);
  const heal = fx.of("oracle-heal")[0]!.task;
  expect(heal).toContain("not json at all"); // the failure output goes to Savant
  expect(heal).toContain(TGT_ORACLE_REL);
  expect(res.report.matched).toBe(4);
  expect(logs(await events(run), "warn").some((m) => m.includes("oracle-heal"))).toBe(true);
});

test("(b) still broken after the heal: VerifyError, stage failed, no report", async () => {
  const run = await lowerRun();
  const fx = vSession({
    oracles: () => file(SRC_ORACLE_REL, oracleProgram("source")) + file(TGT_ORACLE_REL, BROKEN_ORACLE),
    "oracle-heal": () => file(TGT_ORACLE_REL, BROKEN_ORACLE + "// still broken\n"),
  });
  await expect(verify(run, { session: fx.session, iterations: 2 })).rejects.toThrow(VerifyError);
  expect(fx.of("oracle-heal")).toHaveLength(1); // exactly one heal round
  expect(fx.of("mismatch-fix")).toHaveLength(0);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.verify.status).toBe("failed");
  expect(again.state.stages.verify.error).toContain("still fail after one heal round");
  expect(fs.existsSync(run.path("reports", "equivalence_report.json"))).toBe(false);
  expect(ofType(await events(again), "error").some((p) => p.stage === "verify")).toBe(true);
});

test("(b) a broken source oracle is healed too", async () => {
  const run = await lowerRun();
  const fx = vSession({
    oracles: () => file(SRC_ORACLE_REL, BROKEN_ORACLE) + file(TGT_ORACLE_REL, oracleProgram("target")),
    "oracle-heal": () => file(SRC_ORACLE_REL, oracleProgram("source")),
  });
  const res = await verify(run, { session: fx.session, iterations: 2 });
  expect(res.status).toBe("green");
  expect(fx.of("oracle-heal")).toHaveLength(1);
  expect(fs.readFileSync(run.path("oracle", SRC_ORACLE_FILE), "utf8")).toBe(oracleProgram("source").trimEnd() + "\n");
});

// ── (c) module bug → mismatch-fix ──
test("(c) a module bug shows as a mismatch; mismatch-fix repairs the module; parity ends at 100 with an escalation event", async () => {
  const run = await lowerRun({ gamma: BUGGY_GAMMA });
  const fx = vSession({
    oracles: () => bothOracles(),
    "mismatch-fix": () => file("src/gamma.js", GOOD.gamma!) + file("src/unrelated.js", "module.exports = {};\n") + "DONE: gamma upper-cases the whole string.\n",
  });
  const res = await verify(run, { session: fx.session, iterations: 2 });

  expect(res.status).toBe("green");
  expect(fx.calls.map((c) => c.purpose)).toEqual(["oracles", "mismatch-fix"]);
  const task = fx.of("mismatch-fix")[0]!.task;
  expect(task).toContain("v3"); // the failing vector
  expect(task).toContain('"ABC"');
  expect(task).toContain("src/gamma.js");
  expect(res.report).toMatchObject({ vectors: 4, matched: 4, parityPct: 100, fixRounds: 1, mismatches: [] });
  expect(await readWs(run, "src/gamma.js")).toBe(GOOD.gamma!);
  expect(fs.existsSync(run.path("workspace", "src", "unrelated.js"))).toBe(false); // not an allowed path

  const evs = await events(run);
  const esc = ofType(evs, "escalation");
  expect(esc).toHaveLength(1);
  expect(esc[0]).toMatchObject({ filesChanged: ["src/gamma.js"] });
  expect(String(esc[0]!.reason)).toContain("3 → 4 of 4");
  const eq = ofType(evs, "equivalence_result");
  expect(eq.map((e) => [e.round, e.matched])).toEqual([[0, 3], [1, 4]]);
  expect(logs(evs, "warn").some((m) => m.includes("src/unrelated.js") && m.includes("not allowed"))).toBe(true);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.parity).toEqual({ matched: 4, total: 4 });
});

test("(c) a mismatch that Savant cannot fix stays in the report as partial, with the diff", async () => {
  const run = await lowerRun({ gamma: BUGGY_GAMMA });
  const fx = vSession({ oracles: () => bothOracles() }); // mismatch-fix answers with no FILE blocks
  const res = await verify(run, { session: fx.session, iterations: 2 });

  expect(res.status).toBe("partial");
  expect(fx.of("mismatch-fix")).toHaveLength(2); // MAX_FIX_ROUNDS
  expect(fx.of("mismatch-fix")[0]!.effort).toBe("low");
  expect(fx.of("mismatch-fix")[1]!.effort).toBe("high");
  expect(res.report).toMatchObject({ vectors: 4, matched: 3, parityPct: 75, fixRounds: 2 });
  expect(res.report.mismatches).toHaveLength(1);
  const m = res.report.mismatches[0]!;
  expect(m.id).toBe("v3");
  expect(m.input.op).toBe("gamma");
  expect(m.source).toMatchObject({ ok: true, value: "ABC" });
  expect(m.target).toMatchObject({ ok: true, value: "A" });
  expect(m.diff).toEqual(['$: source="ABC" target="A"']);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.verify.status).toBe("done");
  expect(again.state.totals.parity).toEqual({ matched: 3, total: 4 });
});

// ── (d) reverted fix ──
test("(d) a mismatch-fix that breaks a unit test is reverted: both files restored, warning logged, status partial", async () => {
  const run = await lowerRun({ gamma: BUGGY_GAMMA });
  const fx = vSession({
    oracles: () => bothOracles(),
    "mismatch-fix": () => file("src/gamma.js", GOOD.gamma!) + file("src/alpha.js", BAD_ALPHA),
  });
  const res = await verify(run, { session: fx.session, iterations: 2 });

  expect(res.status).toBe("partial");
  expect(fx.of("mismatch-fix")).toHaveLength(2);
  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  expect(await readWs(run, "src/alpha.js")).toBe(GOOD.alpha!);
  const evs = await events(run);
  expect(logs(evs, "warn").filter((m) => m.includes("reverted: fewer tests pass (4 < 5)"))).toHaveLength(2);
  expect(ofType(evs, "escalation")).toHaveLength(0);
  expect(ofType(evs, "files_written").some((p) => (p.paths as string[]).join() === "src/gamma.js,src/alpha.js")).toBe(true);
  expect(res.report).toMatchObject({ matched: 3, fixRounds: 2 });
});

test("(d) a mismatch-fix that writes a module that no longer loads is reverted (its tests fail)", async () => {
  const run = await lowerRun({ gamma: BUGGY_GAMMA });
  const fx = vSession({ oracles: () => bothOracles(), "mismatch-fix": () => file("src/gamma.js", "module.exports = {\n") });
  const res = await verify(run, { session: fx.session, iterations: 2 });
  expect(res.status).toBe("partial");
  expect(await readWs(run, "src/gamma.js")).toBe(BUGGY_GAMMA);
  expect(logs(await events(run), "warn").some((m) => m.includes("reverted: fewer tests pass ("))).toBe(true);
});

// ── (e) reuse ──
test("(e) a second verify reuses the oracle files (no oracles call) unless regenerateOracles", async () => {
  const run = await lowerRun();
  const first = vSession({ oracles: () => bothOracles() });
  await verify(run, { session: first.session, iterations: 2 });
  expect(first.of("oracles")).toHaveLength(1);

  const second = vSession({ oracles: () => bothOracles() });
  const res = await verify(run, { session: second.session, iterations: 2 });
  expect(res.status).toBe("green");
  expect(second.calls).toHaveLength(0);
  expect(logs(await events(run)).some((m) => m.includes("reusing the oracle programs"))).toBe(true);

  const third = vSession({ oracles: () => bothOracles() });
  await verify(run, { session: third.session, iterations: 2, regenerateOracles: true });
  expect(third.of("oracles")).toHaveLength(1);
});

test("(e) with only one of the two oracle files present, Savant is asked again", async () => {
  const run = await lowerRun();
  await fs.promises.mkdir(run.path("oracle"), { recursive: true });
  await fs.promises.writeFile(run.path("oracle", SRC_ORACLE_FILE), oracleProgram("source")); // the target oracle is missing
  const fx = vSession({ oracles: () => bothOracles() });
  const res = await verify(run, { session: fx.session, iterations: 2 });
  expect(res.status).toBe("green");
  expect(fx.of("oracles")).toHaveLength(1);
});

// ── (f) looseErrors ──
test("(f) different error categories are a mismatch, unless looseErrors", async () => {
  const strict = await lowerRun();
  const fxStrict = vSession({ oracles: () => bothOracles("type", "value") });
  const resStrict = await verify(strict, { session: fxStrict.session, iterations: 2 });
  expect(resStrict.status).toBe("partial");
  expect(resStrict.report.matched).toBe(3);
  expect(resStrict.report.mismatches.map((m) => m.id)).toEqual(["v4"]);
  expect(resStrict.report.mismatches[0]!.diff).toEqual(['$.errorCategory: source="type" target="value"']);

  const loose = await lowerRun();
  const fxLoose = vSession({ oracles: () => bothOracles("type", "value") });
  const resLoose = await verify(loose, { session: fxLoose.session, iterations: 2, looseErrors: true });
  expect(resLoose.status).toBe("green");
  expect(resLoose.report).toMatchObject({ matched: 4, parityPct: 100, mismatches: [] });
  expect(fxLoose.of("mismatch-fix")).toHaveLength(0);
});

// ── (g) guard ──
test("(g) verify before lower is done throws VerifyError, marks the stage failed and calls nobody", async () => {
  const run = await lowerRun(GOOD, false);
  const fx = vSession({ oracles: () => bothOracles() });
  await expect(verify(run, { session: fx.session })).rejects.toThrow(VerifyError);
  await expect(verify(run, { session: fx.session })).rejects.toThrow(/lower has not finished/);
  expect(fx.calls).toHaveLength(0);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.verify.status).toBe("failed");
  expect(again.state.stages.verify.error).toContain("lower has not finished");
  expect(fs.existsSync(run.path("oracle"))).toBe(false);
});
