// A toy target language run by node (no Go, no Python) for in-process runStages tests, plus a fake SubQ fetch that answers
// each Savant task by its "TASK: ..." line. Shared by orchestrate.test.ts and cancel-stages.test.ts.
import fs from "node:fs";
import { FeatureIR } from "@submigrate/schemas";
import type { Run } from "../../src/run";
import { module_, packedRun, sseAnswer, tmp } from "./m2-helpers";

export const CHECK_JS = String.raw`const fs = require("fs");
let bad = false;
for (const f of fs.readdirSync("src")) {
  try { new (require("vm").Script)(fs.readFileSync("src/" + f, "utf8")); }
  catch (e) { bad = true; console.log("src/" + f + ":1:1: " + e.message); }
}
process.exit(bad ? 1 : 0);
`;

export const RUNTESTS_JS = String.raw`const fs = require("fs");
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

export const STUB = "module.exports = {};\n";
export const GOOD: Record<string, string> = {
  alpha: "module.exports = { alpha: (x) => x * 2 };\n",
  beta: "module.exports = { beta: (x) => x + 1 };\n",
  gamma: "module.exports = { gamma: (s) => s.toUpperCase() };\n",
};
export const TESTS: Record<string, string> = {
  alpha: 'const assert = require("assert");\nmodule.exports = {\n  t_alpha_double(m) { assert.strictEqual(m.alpha(2), 4); },\n  t_alpha_zero(m) { assert.strictEqual(m.alpha(0), 0); },\n};\n',
  beta: 'const assert = require("assert");\nmodule.exports = {\n  t_beta_inc(m) { assert.strictEqual(m.beta(1), 2); },\n  t_beta_neg(m) { assert.strictEqual(m.beta(-1), 0); },\n};\n',
  gamma: 'const assert = require("assert");\nmodule.exports = {\n  t_gamma_up(m) { assert.strictEqual(m.gamma("a"), "A"); },\n};\n',
};
export const IDS = ["alpha", "beta", "gamma"];
export const SRC_ORACLE_FILE = "submigrate_oracle_source.js";

export const fileBlock = (p: string, c: string): string => "=== FILE: " + p + " ===\n" + c.trimEnd() + "\n=== END FILE ===\n";

/** Oracle program with a fixed elapsedMs (source 20, target 10). */
export function oracleProgram(kind: "source" | "target"): string {
  const impl =
    kind === "source"
      ? 'const impl = { alpha: (x) => x * 2, beta: (x) => x + 1, gamma: (s) => s.toUpperCase() };'
      : 'const impl = { alpha: (x) => require("./src/alpha.js").alpha(x), beta: (x) => require("./src/beta.js").beta(x), gamma: (s) => require("./src/gamma.js").gamma(s) };';
  return [
    'let input = "";',
    'process.stdin.on("data", (d) => (input += d));',
    'process.stdin.on("end", () => {',
    "  const { iterations, vectors } = JSON.parse(input);",
    "  " + impl,
    "  const results = vectors.map((v) => {",
    "    try { return { id: v.id, ok: true, value: impl[v.op](...v.args) }; }",
    '    catch (e) { return { id: v.id, ok: false, errorCategory: "type", errorMessage: String(e.message) }; }',
    "  });",
    "  console.log(JSON.stringify({ results, iterations, elapsedMs: " + (kind === "source" ? 20 : 10) + " }));",
    "});",
    "",
  ].join("\n");
}

export const VECTORS = Array.from({ length: 30 }, (_, i) => {
  const op = IDS[i % 3]!;
  return { id: "v" + (i + 1), op, args: [op === "gamma" ? "abc" + i : i], why: "case " + i };
});

function toyModules() {
  const mod = (id: string, dep: string[] = []) => ({ ...module_(id, dep), targetPath: "src/" + id + ".js", testPath: "test/" + id + ".test.js", testNamePrefix: "t_" + id });
  return [mod("alpha"), mod("beta"), mod("gamma", ["alpha"])];
}

const TOOLCHAIN = {
  language: "toy",
  manifestFiles: { "check.js": CHECK_JS, "runtests.js": RUNTESTS_JS },
  buildCmd: "node check.js",
  testCmd: "node runtests.js",
  testParser: "go-json",
  stubBody: 'throw new Error("todo")',
  oracleFile: "oracle.js",
  oracleCmd: "node oracle.js",
};
const OPERATIONS = IDS.map((id) => ({ name: id, description: id, argsSchema: "[x]", sourceCall: id + "(x)", targetCall: id + "(x)" }));

export function toyIr(): FeatureIR {
  return FeatureIR.parse({
    projectName: "toy",
    summary: "toy",
    sourceLanguage: "python",
    targetLanguage: "toy",
    packageName: "toy",
    sourceToolchain: { language: "python", oracleFile: SRC_ORACLE_FILE, oracleCmd: "node " + SRC_ORACLE_FILE },
    targetToolchain: TOOLCHAIN,
    globalTypes: [],
    modules: toyModules(),
    equivalenceContract: { operations: OPERATIONS, errorMapping: { source: "TypeError", target: "TypeError" } },
    waves: [["alpha", "beta"], ["gamma"]],
  });
}

export function liftAnswer(): string {
  const obj = {
    schemaVersion: 1,
    projectName: "toy",
    summary: "A toy library.",
    sourceLanguage: "python",
    targetLanguage: "toy",
    packageName: "toy",
    sourceToolchain: { language: "python", oracleFile: SRC_ORACLE_FILE, oracleCmd: "node " + SRC_ORACLE_FILE },
    targetToolchain: TOOLCHAIN,
    features: [{ id: "f1", title: "Math", description: "small functions", evidence: ["a.py:1"] }],
    crossLanguageShiftNotes: [],
    globalTypes: [],
    modules: toyModules(),
    darkCode: [],
    equivalenceContract: { operations: OPERATIONS, errorCategories: ["type"], errorMapping: { source: "TypeError", target: "TypeError" }, notes: [] },
    vectors: VECTORS,
  };
  return "Here is the IR.\n```json\n" + JSON.stringify(obj, null, 2) + "\n```\n";
}

export const taskKind = (task: string): string => /^TASK: (.+)$/m.exec(task)?.[1]?.trim() ?? "?";
export const taskModule = (task: string): string => /# Work order: module (\w+)/.exec(task)?.[1] ?? "";

/** What the fake Savant answers when a test does not say otherwise: every module right on the first try. */
export function defaultAnswer(task: string): string {
  const id = taskModule(task);
  switch (taskKind(task)) {
    case "LIFT":
      return liftAnswer();
    case "RED BASELINE":
      return IDS.map((m) => fileBlock("src/" + m + ".js", STUB) + fileBlock("test/" + m + ".test.js", TESTS[m]!)).join("");
    case "IMPLEMENT ONE MODULE":
    case "FIX ONE MODULE":
      return fileBlock("src/" + id + ".js", GOOD[id]!) + "DONE: wrote " + id + ".\n";
    case "ORIGINAL TEST FIXTURES":
      return "FIXTURES: NONE\n";
    case "ORACLES":
      return fileBlock("oracle/" + SRC_ORACLE_FILE, oracleProgram("source")) + fileBlock("oracle.js", oracleProgram("target"));
    default:
      return "no answer";
  }
}

export interface SubqRequest {
  kind: string;
  module: string;
  task: string;
  signal: AbortSignal | null | undefined;
}

/** A fake SubQ endpoint. hook may return an answer, undefined (default answer) or a promise (e.g. one that hangs until aborted). */
export function fakeSubqFetch(hook?: (r: SubqRequest) => string | undefined | Promise<string | undefined>): { fetch: typeof fetch; tasks: string[] } {
  const tasks: string[] = [];
  const fetchFn = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: string }[] };
    const content = String(body.messages?.[1]?.content ?? "");
    const task = content.split("=== CURRENT TASK ===\n")[1] ?? content;
    const kind = taskKind(task);
    tasks.push(kind + (taskModule(task) ? " " + taskModule(task) : ""));
    const custom = hook ? await hook({ kind, module: taskModule(task), task, signal: init?.signal }) : undefined;
    return sseAnswer(custom ?? defaultAnswer(task), { prompt: 1000, cached: kind === "LIFT" ? 0 : 950, completion: 40 });
  }) as typeof fetch;
  return { fetch: fetchFn, tasks };
}

/** A fetch that never answers; it rejects with an AbortError when its signal aborts, like a real fetch. */
export function hangUntilAborted(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    const fail = (): void => reject(new DOMException("The operation was aborted.", "AbortError"));
    if (!signal) return;
    if (signal.aborted) return fail();
    signal.addEventListener("abort", fail, { once: true });
  });
}

/** A packed toy run (pack done) whose worker is the direct "savant" worker. */
export async function packedToyRun(bases: string[]): Promise<Run> {
  const base = await tmp("sm-orch-");
  bases.push(base);
  const run = await packedRun(base, "toy");
  run.cfg.worker = { kind: "savant" } as typeof run.cfg.worker;
  return run;
}

/** A toy run as it looks after lift + red: IR, vectors, workspace with stubs, tests and manifests, a stubs/ copy. */
export async function redToyRun(bases: string[]): Promise<Run> {
  const run = await packedToyRun(bases);
  const ir = toyIr();
  await fs.promises.mkdir(run.path("ir"), { recursive: true });
  await fs.promises.writeFile(run.path("ir", "feature_ir.json"), JSON.stringify(ir));
  await fs.promises.writeFile(run.path("ir", "vectors.json"), JSON.stringify(VECTORS));
  for (const root of ["workspace", "stubs"]) {
    await fs.promises.mkdir(run.path(root, "src"), { recursive: true });
    await fs.promises.mkdir(run.path(root, "test"), { recursive: true });
    for (const [rel, content] of Object.entries(ir.targetToolchain.manifestFiles)) await fs.promises.writeFile(run.path(root, rel), content);
    for (const id of IDS) {
      await fs.promises.writeFile(run.path(root, "src", id + ".js"), STUB);
      await fs.promises.writeFile(run.path(root, "test", id + ".test.js"), TESTS[id]!);
    }
  }
  (ir.waves ?? []).forEach((w, i) => w.forEach((id) => void (run.state.modules[id] = { status: "pending", wave: i, attempts: 0, escalations: 0 })));
  await run.save();
  await run.setStage("lift", "done");
  await run.setStage("red", "done");
  return run;
}
