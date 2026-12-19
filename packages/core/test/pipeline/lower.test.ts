import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import { FeatureIR, type SavantPurpose } from "@submigrate/schemas";
import { lower, LowerError } from "../../src/pipeline/lower";
import type { SavantSession } from "../../src/pipeline/savant-session";
import type { ToolDef, WorkerClient, WorkerConversation, WorkerSendOptions, WorkerSendResult } from "../../src/providers/workers/types";
import { openRun, type Run } from "../../src/run";
import { module_, packedRun, tmp } from "./m2-helpers";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

// ── a made-up "toy" language run by node: no preset, so the IR carries its own toolchain ──
const CHECK_JS = `const fs = require("fs");
let bad = false;
for (const f of fs.readdirSync("src")) {
  try { new (require("vm").Script)(fs.readFileSync("src/" + f, "utf8")); }
  catch (e) { bad = true; console.log("src/" + f + ":1:1: " + e.message); }
}
process.exit(bad ? 1 : 0);
`;

// Prints go-test-json lines: one per exported test of test/<id>.test.js, run against src/<id>.js.
const RUNTESTS_JS = `const fs = require("fs");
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

const STUB = "module.exports = {};\n";
const GOOD: Record<string, string> = {
  alpha: "module.exports = { alpha: (x) => x * 2 };\n",
  beta: "module.exports = { beta: (x) => x + 1 };\n",
  gamma: "module.exports = { gamma: (s) => s.toUpperCase() };\n",
};
const WRONG_BETA = "module.exports = { beta: (x) => x + 2 };\n"; // compiles, fails both beta tests
const BROKEN_BETA = "module.exports = {\n"; // does not compile
const TESTS: Record<string, string> = {
  alpha: 'const assert = require("assert");\nmodule.exports = {\n  t_alpha_double(m) { assert.strictEqual(m.alpha(2), 4); },\n  t_alpha_zero(m) { assert.strictEqual(m.alpha(0), 0); },\n};\n',
  beta: 'const assert = require("assert");\nmodule.exports = {\n  t_beta_inc(m) { assert.strictEqual(m.beta(1), 2); },\n  t_beta_neg(m) { assert.strictEqual(m.beta(-1), 0); },\n};\n',
  gamma: 'const assert = require("assert");\nmodule.exports = {\n  t_gamma_up(m) { assert.strictEqual(m.gamma("a"), "A"); },\n};\n',
};
const IDS = ["alpha", "beta", "gamma"];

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

/** A run as it looks after lift + red: IR, workspace with stubs + tests + manifests, stubs/ snapshot, every module pending. */
async function redRun(): Promise<Run> {
  const base = await tmp("sm-lower-");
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
  (ir.waves ?? []).forEach((w, i) => w.forEach((id) => void (run.state.modules[id] = { status: "pending", wave: i, attempts: 0, escalations: 0 })));
  await run.save();
  await run.setStage("lift", "done");
  await run.setStage("red", "done");
  return run;
}

// ── fakes ──
type Tool = (name: string, input: unknown) => Promise<{ content: string; isError?: boolean }>;
interface Turn {
  id: string;
  /** 1 = the work order, 2 = the first fix turn, … */
  turn: number;
  text: string;
  onTool: Tool;
  conv: WorkerConversation;
}
interface Sent {
  id: string;
  turn: number;
  text: string;
  conv: WorkerConversation;
  messagesBefore: number;
}

/** Every module's worker writes the right code unless "behave" says otherwise. */
function fakeWorker(behave: (t: Turn) => Promise<string | void> = async () => undefined) {
  const sent: Sent[] = [];
  const state = new Map<WorkerConversation, { id: string; turn: number }>();
  const write = async (onTool: Tool, id: string, content: string): Promise<void> => {
    const r = await onTool("write_file", { path: "src/" + id + ".js", content });
    if (r.isError) throw new Error("write_file failed: " + r.content);
  };
  const worker: WorkerClient = {
    label: "fake:worker",
    model: "fake",
    startConversation(system: string, tools: ToolDef[]): WorkerConversation {
      const conv: WorkerConversation = { provider: "fake", system, tools, messages: [] };
      state.set(conv, { id: "", turn: 0 });
      return conv;
    },
    async send(conv: WorkerConversation, text: string, opts: WorkerSendOptions): Promise<WorkerSendResult> {
      const st = state.get(conv)!;
      if (!st.id) st.id = /# Work order: module (\w+)/.exec(text)![1]!;
      st.turn++;
      sent.push({ id: st.id, turn: st.turn, text, conv, messagesBefore: conv.messages.length });
      conv.messages.push({ role: "user", content: text });
      const t: Turn = { id: st.id, turn: st.turn, text, onTool: opts.onTool, conv };
      const custom = await behave(t);
      if (custom === undefined) await write(opts.onTool, st.id, GOOD[st.id]!);
      conv.messages.push({ role: "assistant", content: "DONE: " + st.id });
      return { finalText: "DONE: wrote " + st.id, usage: { input: 1, output: 1 }, turns: 1, stopReason: "end", costUsd: 0 };
    },
  };
  return { worker, sent, write };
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

/** A Savant that answers every escalation with "escalation" and every oracle question with "oracle". */
function fakeSession(escalation: string, oracle = "alpha doubles its input") {
  const calls: { purpose: string; task: string }[] = [];
  const session: SavantSession = {
    prefix: { text: "prefix", estTokens: 10, cacheKey: "k" },
    async call(purpose, task) {
      calls.push({ purpose, task });
      const text = purpose === "escalation" ? escalation : oracle;
      return { text, record: record(purpose, calls.length, text), warm: false, rawUsage: null };
    },
  };
  return { session, calls };
}

const file = (p: string, c: string): string => "=== FILE: " + p + " ===\n" + c + "\n=== END FILE ===\n";
const events = async (run: Run) => (await run.events.readAll()) as { type: string; payload: Record<string, unknown> }[];
const ofType = (evs: { type: string; payload: Record<string, unknown> }[], type: string) => evs.filter((e) => e.type === type).map((e) => e.payload);
const statuses = (evs: { type: string; payload: Record<string, unknown> }[], id: string) =>
  ofType(evs, "module_status").filter((p) => p.moduleId === id).map((p) => p.status);
const readWs = (run: Run, rel: string) => fs.promises.readFile(run.path("workspace", rel), "utf8");

test("happy path: every worker gets it right, all modules go green and the final report is written", async () => {
  const run = await redRun();
  const { worker, sent } = fakeWorker();
  const { session, calls } = fakeSession("unused");
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  expect(res.stoppedReason).toBeUndefined();
  expect(res.summary).toMatchObject({ total: 5, passed: 5, failed: 0 });
  expect(res.summary.byModule.beta).toEqual({ passed: 2, total: 2 });
  expect(sent.length).toBe(3); // one work order each, no fix turns
  expect(calls.length).toBe(0);
  expect(sent[0]!.text).toContain("# Work order: module");

  const final = JSON.parse(await fs.promises.readFile(run.path("reports", "tests-final.json"), "utf8"));
  expect(final).toMatchObject({ total: 5, passed: 5, failed: 0 });

  const again = await openRun(run.cfg, run.id);
  for (const id of IDS) expect(again.state.modules[id]!.status).toBe("green");
  expect(again.state.modules.alpha).toMatchObject({ wave: 0, attempts: 1, escalations: 0 });
  expect(again.state.modules.gamma).toMatchObject({ wave: 1, attempts: 1 });
  expect(again.state.stages.lower.status).toBe("done");
  expect(again.state.totals.tests).toEqual({ passed: 5, failed: 0, total: 5 });
  expect(again.state.totals.workers.calls).toBe(3);

  const evs = await events(again);
  const waves = ofType(evs, "wave_started");
  expect(waves.map((w) => w.modules)).toEqual([["alpha", "beta"], ["gamma"]]);
  expect(statuses(evs, "alpha")).toEqual(["coding", "green"]);
  expect(statuses(evs, "gamma")).toEqual(["coding", "green"]);
  const progress = ofType(evs, "test_progress");
  expect(progress.some((p) => p.phase === "final" && p.passed === 5 && p.total === 5)).toBe(true);
  expect(progress.find((p) => p.phase === "wave" && p.wave === 1)).toMatchObject({ passed: 4, failed: 1, total: 5 }); // gamma is still a stub after wave 1
  expect(ofType(evs, "build_result").every((b) => b.ok === true)).toBe(true);
  expect(ofType(evs, "worker_note").length).toBe(3);
  expect(await readWs(run, "src/beta.js")).toBe(GOOD.beta!);
});

test("self-heal: a failing test sends the failure back on the same conversation and the fix turn goes green", async () => {
  const run = await redRun();
  const { worker, sent, write } = fakeWorker(async (t) => {
    if (t.id === "beta" && t.turn === 1) await write(t.onTool, "beta", WRONG_BETA);
    else if (t.id === "beta") await write(t.onTool, "beta", GOOD.beta!);
    else return undefined;
    return "custom";
  });
  const { session, calls } = fakeSession("unused");
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  const beta = sent.filter((s) => s.id === "beta");
  expect(beta.map((s) => s.turn)).toEqual([1, 2]);
  expect(beta[1]!.conv).toBe(beta[0]!.conv); // same conversation: the fix turn continues it
  expect(beta[0]!.messagesBefore).toBe(0);
  expect(beta[1]!.messagesBefore).toBe(2); // work order + first answer are still in the messages
  expect(beta[1]!.conv.messages.length).toBe(4);
  expect(beta[1]!.text).toContain("tests for your module fail");
  expect(beta[1]!.text).toContain("src/beta.js");
  expect(beta[1]!.text).toContain("t_beta_inc"); // the failing test is named in the failure text
  expect(sent.filter((s) => s.id === "alpha").length).toBe(1);
  expect(calls.length).toBe(0);

  const again = await openRun(run.cfg, run.id);
  expect(again.state.modules.beta).toMatchObject({ status: "green", attempts: 2, escalations: 0 });
  const evs = await events(again);
  expect(statuses(evs, "beta")).toEqual(["coding", "healing", "green"]);
  expect(await readWs(run, "src/beta.js")).toBe(GOOD.beta!);
});

test("escalation: after two failed worker attempts the Savant fixes the file with a FILE block", async () => {
  const run = await redRun();
  const { worker, sent, write } = fakeWorker(async (t) => {
    if (t.id !== "beta") return undefined;
    await write(t.onTool, "beta", WRONG_BETA);
    return "custom";
  });
  const { session, calls } = fakeSession("The increment was off by one.\n" + file("src/beta.js", GOOD.beta!.trimEnd()));
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  expect(sent.filter((s) => s.id === "beta").length).toBe(2); // MAX_WORKER_ATTEMPTS, then escalation
  expect(calls.length).toBe(1);
  expect(calls[0]!.purpose).toBe("escalation");
  expect(calls[0]!.task).toContain("beta");
  expect(calls[0]!.task).toContain("t_beta_inc");

  const again = await openRun(run.cfg, run.id);
  expect(again.state.modules.beta).toMatchObject({ status: "green", attempts: 2, escalations: 1 });
  const evs = await events(again);
  expect(statuses(evs, "beta")).toEqual(["coding", "healing", "escalated", "green"]);
  const esc = ofType(evs, "escalation");
  expect(esc.length).toBe(1);
  expect(esc[0]).toMatchObject({ moduleId: "beta", filesChanged: ["src/beta.js"] });
  expect(ofType(evs, "files_written").some((p) => p.by === "savant" && p.moduleId === "beta")).toBe(true);
  expect(await readWs(run, "src/beta.js")).toBe(GOOD.beta!);
});

test("escalation: FILE blocks for paths the module may not write are ignored", async () => {
  const run = await redRun();
  const { worker, write } = fakeWorker(async (t) => {
    if (t.id !== "beta") return undefined;
    await write(t.onTool, "beta", WRONG_BETA);
    return "custom";
  });
  const answer = file("src/beta.js", GOOD.beta!.trimEnd()) + file("src/alpha.js", "module.exports = {};") + file("test/beta.test.js", "module.exports = {};");
  const { session } = fakeSession(answer);
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  const evs = await events(run);
  expect(ofType(evs, "escalation")[0]).toMatchObject({ filesChanged: ["src/beta.js"] });
  expect(await readWs(run, "test/beta.test.js")).toBe(TESTS.beta!); // tests stay read-only without a TEST_AMENDMENT
  expect(await readWs(run, "src/alpha.js")).toBe(GOOD.alpha!);
});

test("revert: code that never compiles is put back to the stub, the stage still finishes as partial", async () => {
  const run = await redRun();
  const { worker, sent, write } = fakeWorker(async (t) => {
    if (t.id !== "beta") return undefined;
    await write(t.onTool, "beta", BROKEN_BETA);
    return "custom";
  });
  const { session, calls } = fakeSession("I could not find a fix for this one.");
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("partial");
  expect(res.summary).toMatchObject({ total: 5, passed: 3, failed: 2 });
  expect(sent.filter((s) => s.id === "beta").length).toBe(2);
  expect(sent.find((s) => s.id === "beta" && s.turn === 2)!.text).toContain("src/beta.js:1:1"); // compile error is mapped to the module and sent back
  expect(calls.map((c) => c.purpose)).toEqual(["escalation"]);
  expect(await readWs(run, "src/beta.js")).toBe(STUB);

  const again = await openRun(run.cfg, run.id);
  expect(again.state.modules.beta).toMatchObject({ status: "reverted", escalations: 1 });
  expect(again.state.modules.alpha!.status).toBe("green");
  expect(again.state.modules.gamma!.status).toBe("green");
  expect(again.state.stages.lower.status).toBe("done");
  const evs = await events(again);
  expect(statuses(evs, "beta")).toEqual(["coding", "healing", "escalated", "reverted"]);
  expect(ofType(evs, "escalation")[0]).toMatchObject({ moduleId: "beta", filesChanged: [] });
  expect(ofType(evs, "build_result").some((b) => b.ok === false)).toBe(true);
  expect(ofType(evs, "test_progress").some((p) => p.phase === "final" && p.passed === 3 && p.failed === 2)).toBe(true);
  const final = JSON.parse(await fs.promises.readFile(run.path("reports", "tests-final.json"), "utf8"));
  expect(final.byModule.beta).toEqual({ passed: 0, total: 2 });
});

test("resume: calling lower again on a green run skips every wave and never calls a worker", async () => {
  const run = await redRun();
  const first = fakeWorker();
  const { session } = fakeSession("unused");
  await lower(run, { worker: first.worker, session, concurrency: 2, fixtures: false });
  expect(first.sent.length).toBe(3);

  const reopened = await openRun(run.cfg, run.id);
  const second = fakeWorker();
  const res = await lower(reopened, { worker: second.worker, session, concurrency: 2, fixtures: false });

  expect(second.sent.length).toBe(0);
  expect(res.status).toBe("green");
  expect(res.summary.passed).toBe(5);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lower.status).toBe("done");
  for (const id of IDS) expect(again.state.modules[id]!.status).toBe("green");
  const evs = await events(again);
  expect(ofType(evs, "wave_started").length).toBe(2); // only the two from the first run
  const logs = ofType(evs, "log").map((p) => String(p.message));
  expect(logs.filter((m) => m.includes("every module is already green, skipping")).length).toBe(2);
});

test("resume: a green module whose file was put back to the stub is redone", async () => {
  const run = await redRun();
  const { session } = fakeSession("unused");
  await lower(run, { worker: fakeWorker().worker, session, concurrency: 2, fixtures: false });
  await fs.promises.writeFile(run.path("workspace", "src", "gamma.js"), STUB);

  const reopened = await openRun(run.cfg, run.id);
  const second = fakeWorker();
  const res = await lower(reopened, { worker: second.worker, session, concurrency: 2, fixtures: false });
  expect(second.sent.map((s) => s.id)).toEqual(["gamma"]);
  expect(res.status).toBe("green");
});

test("oracle: a worker that asks the global oracle produces oracle_query and oracle_answer events", async () => {
  const run = await redRun();
  let toolAnswer = "";
  const { worker, write } = fakeWorker(async (t) => {
    if (t.id !== "alpha") return undefined;
    const r = await t.onTool("query_global_oracle", { question: "What does alpha return for negative numbers?" });
    toolAnswer = r.content;
    await write(t.onTool, "alpha", GOOD.alpha!);
    return "custom";
  });
  const { session, calls } = fakeSession("unused", "It doubles negatives too.");
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  expect(toolAnswer).toBe("It doubles negatives too.");
  expect(calls.map((c) => c.purpose)).toEqual(["oracle"]);
  expect(calls[0]!.task).toContain("negative numbers");
  const evs = await events(run);
  const q = ofType(evs, "oracle_query");
  const a = ofType(evs, "oracle_answer");
  expect(q.length).toBe(1);
  expect(q[0]).toMatchObject({ asker: "worker", moduleId: "alpha", question: "What does alpha return for negative numbers?" });
  expect(a.length).toBe(1);
  expect(a[0]).toMatchObject({ qid: q[0]!.qid });
  expect(statuses(evs, "alpha")).toEqual(["coding", "oracle", "coding", "green"]);
});

test("budget: when the spending limit is already reached the stage stops early instead of throwing", async () => {
  const run = await redRun();
  run.cfg.limits.maxRunUsd = 0;
  const { worker, sent } = fakeWorker();
  const { session } = fakeSession("unused");
  const res = await lower(run, { worker, session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("partial");
  expect(res.stoppedReason).toContain("SUBMIGRATE_MAX_RUN_USD");
  expect(sent.length).toBe(0);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lower.status).toBe("done");
  expect(again.state.modules.alpha!.status).toBe("pending");
  const evs = await events(again);
  expect(ofType(evs, "log").some((p) => p.level === "warn" && String(p.message).startsWith("stopping early"))).toBe(true);
  expect(ofType(evs, "test_progress").some((p) => p.phase === "final")).toBe(true);
  expect(fs.existsSync(run.path("reports", "tests-final.json"))).toBe(true);
});

test("lower refuses to run before red is done", async () => {
  const run = await redRun();
  await run.setStage("red", "pending");
  const { worker, sent } = fakeWorker();
  await expect(lower(run, { worker, session: fakeSession("x").session, fixtures: false })).rejects.toThrow(LowerError);
  expect(sent.length).toBe(0);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lower.status).toBe("failed");
  expect(again.state.stages.lower.error).toContain("red has not finished");
});

// ── direct mode: no tool-loop worker, one Savant "worker" call per module attempt ──
/** answer(id, task, n): the Savant's text for the n-th "worker" call about module id. */
function directSession(answer: (id: string, task: string, n: number) => string) {
  const calls: { purpose: string; task: string; id: string; n: number }[] = [];
  const perModule = new Map<string, number>();
  const session: SavantSession = {
    prefix: { text: "prefix", estTokens: 10, cacheKey: "k" },
    async call(purpose, task) {
      const id = /# Work order: module (\w+)/.exec(task)?.[1] ?? "";
      const n = (perModule.get(id) ?? 0) + 1;
      perModule.set(id, n);
      calls.push({ purpose, task, id, n });
      const text = purpose === "worker" ? answer(id, task, n) : "no fix";
      return { text, record: record(purpose, calls.length, text), warm: false, rawUsage: null };
    },
  };
  return { session, calls };
}
const goodAnswer = (id: string): string => file("src/" + id + ".js", GOOD[id]!.trimEnd()) + "DONE: wrote " + id + ".\n";
const directRun = async (): Promise<Run> => {
  const run = await redRun();
  run.cfg.worker = { kind: "savant" } as typeof run.cfg.worker;
  return run;
};

test("direct mode: one Savant worker call per module writes the FILE block and every module goes green", async () => {
  const run = await directRun();
  const { session, calls } = directSession((id) => goodAnswer(id));
  const res = await lower(run, { session, concurrency: 2, fixtures: false }); // no worker: direct mode

  expect(res.status).toBe("green");
  expect(res.summary).toMatchObject({ total: 5, passed: 5, failed: 0 });
  expect(calls.length).toBe(3);
  expect(calls.every((c) => c.purpose === "worker")).toBe(true);
  expect(calls[0]!.task).toContain("TASK: IMPLEMENT ONE MODULE");
  const again = await openRun(run.cfg, run.id);
  for (const id of IDS) expect(again.state.modules[id]).toMatchObject({ status: "green", attempts: 1, escalations: 0 });
  const evs = await events(again);
  const notes = ofType(evs, "worker_note");
  expect(notes.map((n) => n.moduleId).sort()).toEqual(IDS);
  expect(notes.find((n) => n.moduleId === "beta")!.text).toBe("DONE: wrote beta.");
  const written = ofType(evs, "files_written").filter((p) => p.by === "worker");
  expect(written.map((p) => (p.paths as string[])[0]).sort()).toEqual(["src/alpha.js", "src/beta.js", "src/gamma.js"]);
  expect(statuses(evs, "beta")).toEqual(["coding", "green"]);
  expect(await readWs(run, "src/beta.js")).toBe(GOOD.beta!);
});

test("direct mode self-heal: the second call is a FIX task naming the failing test and goes green", async () => {
  const run = await directRun();
  const { session, calls } = directSession((id, _task, n) => (id === "beta" && n === 1 ? file("src/beta.js", WRONG_BETA.trimEnd()) + "DONE: first try.\n" : goodAnswer(id)));
  const res = await lower(run, { session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  const beta = calls.filter((c) => c.id === "beta");
  expect(beta.length).toBe(2);
  expect(beta[0]!.task.startsWith("TASK: IMPLEMENT ONE MODULE")).toBe(true);
  expect(beta[1]!.task.startsWith("TASK: FIX ONE MODULE")).toBe(true);
  expect(beta[1]!.task).toContain("t_beta_inc");
  expect(beta[1]!.task).toContain(WRONG_BETA.trim()); // the failed attempt is shown as the current file
  expect(calls.filter((c) => c.id === "alpha").length).toBe(1);
  expect(calls.every((c) => c.purpose === "worker")).toBe(true); // no escalation needed
  const again = await openRun(run.cfg, run.id);
  expect(again.state.modules.beta).toMatchObject({ status: "green", attempts: 2, escalations: 0 });
  expect(statuses(await events(again), "beta")).toEqual(["coding", "healing", "green"]);
});

test("direct mode: FILE blocks for any path but the module's own file are ignored with a warning", async () => {
  const run = await directRun();
  const evil = file("src/alpha.js", "module.exports = {};") + file("test/beta.test.js", "module.exports = {};") + file("../evil.js", "x");
  const { session } = directSession((id) => (id === "beta" ? evil + goodAnswer("beta") : goodAnswer(id)));
  const res = await lower(run, { session, concurrency: 2, fixtures: false });

  expect(res.status).toBe("green");
  expect(await readWs(run, "src/alpha.js")).toBe(GOOD.alpha!);
  expect(await readWs(run, "test/beta.test.js")).toBe(TESTS.beta!);
  expect(fs.existsSync(run.path("evil.js"))).toBe(false);
  const evs = await events(run);
  const warns = ofType(evs, "log").filter((p) => p.level === "warn").map((p) => String(p.message));
  expect(warns.some((m) => m.includes("ignored FILE block src/alpha.js"))).toBe(true);
  expect(warns.some((m) => m.includes("ignored FILE block test/beta.test.js"))).toBe(true);
  expect(ofType(evs, "files_written").filter((p) => p.by === "worker" && p.moduleId === "beta")).toEqual([{ by: "worker", moduleId: "beta", paths: ["src/beta.js"] }]);
});
