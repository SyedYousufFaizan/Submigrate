// CLI regression (TUI_PLAN.md §7, T2 gate): drive the real CLI on the toy language against a fake SubQ server on
// 127.0.0.1 and compare what it prints (stdout, stderr, exit code) with a recorded transcript. Durations, temp paths and
// run ids are normalized. Re-record on purpose with: UPDATE_GOLDEN=1 bun test apps/cli/test/transcript.test.ts
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "@submigrate/core/config";
import { createRun, type Run } from "@submigrate/core/run";

const CLI = path.join(import.meta.dir, "..", "src", "index.ts");
const GOLDEN = path.join(import.meta.dir, "__golden__", "transcript.txt");

// ── the toy language of packages/core/test/pipeline/lower.test.ts: node builds, tests and runs the oracles ──
const CHECK_JS = String.raw`const fs = require("fs");
let bad = false;
for (const f of fs.readdirSync("src")) {
  try { new (require("vm").Script)(fs.readFileSync("src/" + f, "utf8")); }
  catch (e) { bad = true; console.log("src/" + f + ":1:1: " + e.message); }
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

const STUB = "module.exports = {};\n";
const GOOD: Record<string, string> = {
  alpha: "module.exports = { alpha: (x) => x * 2 };\n",
  beta: "module.exports = { beta: (x) => x + 1 };\n",
  gamma: "module.exports = { gamma: (s) => s.toUpperCase() };\n",
};
const FIRST_TRY: Record<string, string> = {
  alpha: GOOD.alpha!,
  beta: "module.exports = { beta: (x) => x + 2 };\n", // compiles, fails both beta tests → one heal turn
  gamma: "module.exports = { gamma: (s) => s[0].toUpperCase() };\n", // passes its unit test, fails a vector → mismatch-fix in verify
};
const TESTS: Record<string, string> = {
  alpha: 'const assert = require("assert");\nmodule.exports = {\n  t_alpha_double(m) { assert.strictEqual(m.alpha(2), 4); },\n  t_alpha_zero(m) { assert.strictEqual(m.alpha(0), 0); },\n};\n',
  beta: 'const assert = require("assert");\nmodule.exports = {\n  t_beta_inc(m) { assert.strictEqual(m.beta(1), 2); },\n  t_beta_neg(m) { assert.strictEqual(m.beta(-1), 0); },\n};\n',
  gamma: 'const assert = require("assert");\nmodule.exports = {\n  t_gamma_up(m) { assert.strictEqual(m.gamma("a"), "A"); },\n};\n',
};
const IDS = ["alpha", "beta", "gamma"];
const SRC_ORACLE_FILE = "submigrate_oracle_source.js";

/** Oracle program with a fixed elapsedMs, so speedup lines are the same on every machine. */
function oracleProgram(kind: "source" | "target"): string {
  const impl =
    kind === "source"
      ? 'const impl = { alpha: (x) => x * 2, beta: (x) => x + 1, gamma: (s) => { if (typeof s !== "string") throw new TypeError("need string"); return s.toUpperCase(); } };'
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

const file = (p: string, c: string): string => "=== FILE: " + p + " ===\n" + c.trimEnd() + "\n=== END FILE ===\n";

function liftAnswer(): string {
  const mod = (id: string, dependsOn: string[] = []) => ({
    id,
    title: "Module " + id,
    targetPath: "src/" + id + ".js",
    testPath: "test/" + id + ".test.js",
    testNamePrefix: "t_" + id,
    sourceFiles: ["src/" + id + ".py"],
    dependsOn,
    publicSignatures: [id + "(x)"],
    behavioralRules: ["rule for " + id],
    edgeCasesFromHumanTests: [],
    gitHistoryHazards: [],
    untestedDarkBehaviors: [],
  });
  const ops = IDS.map((id) => ({ name: id, description: id, argsSchema: "[x]", sourceCall: id + "(x)", targetCall: id + "(x)" }));
  const vectors = Array.from({ length: 30 }, (_, i) => {
    const op = IDS[i % 3]!;
    const args = op === "gamma" ? [i === 29 ? 5 : "abc" + i] : [i];
    return { id: "v" + (i + 1), op, args, why: "case " + i };
  });
  const obj = {
    schemaVersion: 1,
    projectName: "toy",
    summary: "A toy library.",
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
      oracleFile: "oracle.js",
      oracleCmd: "node oracle.js",
    },
    features: [{ id: "f1", title: "Math", description: "small functions", evidence: ["src/alpha.py:1"] }],
    crossLanguageShiftNotes: [],
    globalTypes: [],
    modules: [mod("alpha"), mod("beta"), mod("gamma", ["alpha"])],
    darkCode: [],
    equivalenceContract: { operations: ops, errorCategories: ["type"], errorMapping: { source: "TypeError", target: "TypeError" }, notes: [] },
    vectors,
  };
  return "Here is the IR.\n```json\n" + JSON.stringify(obj, null, 2) + "\n```\n";
}

/** The fake Savant's answer, chosen by the task's "TASK: ..." line. */
function answer(task: string): string {
  const kind = /^TASK: (.+)$/m.exec(task)?.[1]?.trim() ?? "";
  const id = /# Work order: module (\w+)/.exec(task)?.[1] ?? "";
  switch (kind) {
    case "LIFT":
      return liftAnswer();
    case "RED BASELINE":
      return IDS.map((m) => file("src/" + m + ".js", STUB) + file("test/" + m + ".test.js", TESTS[m]!)).join("");
    case "IMPLEMENT ONE MODULE":
      return file("src/" + id + ".js", FIRST_TRY[id]!) + "DONE: wrote " + id + ".\n";
    case "FIX ONE MODULE":
      return file("src/" + id + ".js", GOOD[id]!) + "DONE: fixed " + id + ".\n";
    case "ORIGINAL TEST FIXTURES":
      return "FIXTURES: NONE\n";
    case "ORACLES":
      return file("oracle/" + SRC_ORACLE_FILE, oracleProgram("source")) + file("oracle.js", oracleProgram("target"));
    case "MISMATCH FIX":
      return file("src/gamma.js", GOOD.gamma!) + "DONE: gamma upper-cases the whole string.\n";
    default:
      return "I have no answer for: " + kind;
  }
}

function sse(text: string, cold: boolean): Response {
  const chunk = (delta: Record<string, unknown>): string =>
    "data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n";
  const usage = {
    prompt_tokens: 1000,
    completion_tokens: 40,
    total_tokens: 1040,
    prompt_tokens_details: { cached_tokens: cold ? 0 : 950 },
    completion_tokens_details: { reasoning_tokens: 10 },
  };
  const body =
    chunk({ role: "assistant", content: "" }) +
    chunk({ content: text }) +
    "data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage }) + "\n\n" +
    "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

let server: ReturnType<typeof Bun.serve> | undefined;
let base = "";
const tasks: string[] = [];

beforeAll(async () => {
  base = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), "sm-transcript-")));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { messages?: { content?: string }[] };
      const content = String(body.messages?.[1]?.content ?? "");
      const task = content.split("=== CURRENT TASK ===\n")[1] ?? content;
      tasks.push(/^TASK: (.+)$/m.exec(task)?.[1] ?? "?");
      return sse(answer(task), /^TASK: LIFT$/m.test(task));
    },
  });
});

afterAll(async () => {
  void server?.stop(true);
  if (base) await fs.promises.rm(base, { recursive: true, force: true });
});

function cfgFor(runsDir: string) {
  const c = loadConfig({ SUBQ_API_KEY: "test-key-not-real" });
  c.runsDir = runsDir;
  return c;
}

/** A run whose pack stage is done (pack/prefix.txt + manifest written by hand). */
async function packedRun(name: string): Promise<Run> {
  const repo = path.join(base, name);
  await fs.promises.mkdir(repo, { recursive: true });
  await fs.promises.writeFile(path.join(repo, "alpha.py"), "def alpha(x):\n    return x * 2\n");
  const run = await createRun(cfgFor(path.join(base, "runs")), { input: repo, to: "toy" });
  const prefix = "SUBMIGRATE ARCHIVE v1 · repo: " + name + "\n=== END OF IMMUTABLE REPOSITORY ARCHIVE ===\n";
  await fs.promises.mkdir(run.path("pack"), { recursive: true });
  await fs.promises.writeFile(run.path("pack", "prefix.txt"), prefix);
  await fs.promises.writeFile(
    run.path("pack", "manifest.json"),
    JSON.stringify({
      cacheKey: "submigrate-" + name + "-toy-0123456789ab",
      prefixSha256: "0".repeat(64),
      bytes: prefix.length,
      estTokens: 1000,
      sections: [],
      files: [],
      skipped: [],
      git: { commitsIncluded: 0, commitsTotal: 0 },
      reference: [],
      overBudget: false,
    }),
  );
  run.state.sourceLanguage = "python";
  await run.save();
  await run.setStage("pack", "done");
  await run.events.flush();
  return run;
}

interface Step {
  args: string[];
  code: number | null;
  stdout: string;
  stderr: string;
}

async function cli(args: string[]): Promise<Step> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? base,
    TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
    NO_COLOR: "1",
    SUBQ_API_KEY: "test-key-not-real",
    SUBQ_BASE_URL: "http://127.0.0.1:" + server!.port + "/v1",
    SUBMIGRATE_WORKER: "savant",
    SUBMIGRATE_WORKER_CONCURRENCY: "1",
  };
  // cwd is the temp folder: Bun loads .env from the working directory, and there is none there.
  const p = Bun.spawn(["bun", CLI, "--runs-dir", path.join(base, "runs"), ...args], { cwd: base, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { args, code, stdout, stderr };
}

const VOLATILE_KEYS = new Set(["ts", "durationMs", "ttftMs", "startedAt", "finishedAt", "createdAt", "generatedAt"]);

function normalize(text: string, ids: Record<string, string>): string {
  let s = text.split(base).join("<BASE>");
  for (const [id, label] of Object.entries(ids)) s = s.split(id).join(label);
  return s.replace(/\b\d+(?:\.\d+)? (ms|s)\b/g, "<t>");
}

function normalizeJsonLines(text: string, ids: Record<string, string>): string {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const scrub = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(scrub);
        if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, VOLATILE_KEYS.has(k) ? "<t>" : scrub(x)]));
        return v;
      };
      return normalize(JSON.stringify(scrub(JSON.parse(l))), ids);
    })
    .join("\n");
}

test("CLI transcript on the toy language is unchanged (lift --review, resume, lower, verify, --json, failures)", async () => {
  const b = await packedRun("toy-repo");
  const c = await packedRun("other-repo");
  const ids = { [b.id]: "<RUN_B>", [c.id]: "<RUN_C>" };

  const steps: Step[] = [];
  steps.push(await cli(["lift", b.id, "--review"])); // pauses for review: exit 2, no editor (not a terminal)
  steps.push(await cli(["resume", b.id])); // re-checks the IR, then red → lower → verify
  steps.push(await cli(["resume", b.id])); // nothing left to run
  steps.push(await cli(["lower", b.id])); // every wave already green
  steps.push(await cli(["verify", b.id, "--loose-errors"])); // reuses the oracle programs
  steps.push(await cli(["--json", "verify", b.id]));
  steps.push(await cli(["--quiet", "verify", b.id]));
  steps.push(await cli(["lower", c.id])); // red has not run: exit 1
  steps.push(await cli(["verify", "no-such-run"])); // unknown run: exit 3

  const transcript = steps
    .map((st) => {
      const json = st.args.includes("--json");
      return [
        "$ submigrate " + normalize(st.args.join(" "), ids),
        "[exit " + st.code + "]",
        "--- stdout",
        json ? normalizeJsonLines(st.stdout, ids) : normalize(st.stdout, ids).trimEnd(),
        "--- stderr",
        normalize(st.stderr, ids).trimEnd(),
        "",
      ].join("\n");
    })
    .join("\n");
  // Every event both runs wrote, in order (type plus the fields that say what happened).
  const eventLines = async (run: Run, label: string): Promise<string> => {
    const lines = (await fs.promises.readFile(run.path("events.jsonl"), "utf8")).split("\n").filter((l) => l.trim() !== "");
    return lines
      .map((l) => {
        const e = JSON.parse(l) as { seq: number; type: string; payload: Record<string, unknown> };
        const p = e.payload;
        const what =
          e.type === "log" ? String(p.level) + " " + String(p.message)
          : e.type === "error" ? String(p.stage) + " " + String(p.message)
          : e.type === "stage_started" || e.type === "stage_finished" ? String(p.stage) + " " + String(p.status ?? "") + (p.error ? " " + String(p.error) : "")
          : e.type === "module_status" ? String(p.moduleId) + " " + String(p.status) + " #" + String(p.attempt)
          : e.type === "run_finished" ? String(p.status)
          : e.type === "savant_call" ? String(p.purpose)
          : "";
        return label + " " + e.seq + " " + e.type + (what ? " " + normalize(what, ids) : "");
      })
      .join("\n");
  };
  const full =
    transcript + "\n--- Savant tasks, in order\n" + tasks.join("\n") + "\n\n--- events.jsonl\n" + (await eventLines(b, "B")) + "\n" + (await eventLines(c, "C")) + "\n";

  if (process.env.UPDATE_GOLDEN === "1" || !fs.existsSync(GOLDEN)) {
    fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
    fs.writeFileSync(GOLDEN, full);
  }
  expect(full).toBe(fs.readFileSync(GOLDEN, "utf8"));
}, 120_000);
