import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import { FeatureIR } from "@submigrate/schemas";
import { openRun } from "../../src/run";
import { red, RedError } from "../../src/pipeline/red";
import { asJsonAnswer, fakeSubq, module_, packedRun, tmp, type Captured } from "./m2-helpers";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

// A made-up "toy" language run by node: no preset, so the IR carries its own toolchain.
const CHECK_JS = `const fs = require("fs");
let bad = false;
for (const f of fs.readdirSync("src")) {
  try { new (require("vm").Script)(fs.readFileSync("src/" + f, "utf8")); }
  catch (e) { bad = true; console.log("src/" + f + ":1:1: " + e.message); }
}
process.exit(bad ? 1 : 0);
`;

function toyIr(): FeatureIR {
  const mod = (id: string, dep: string[] = []) => ({ ...module_(id, dep), targetPath: "src/" + id + ".js", testPath: "test/" + id + ".test.js", testNamePrefix: "t_" + id });
  return FeatureIR.parse({
    projectName: "toy",
    summary: "toy",
    sourceLanguage: "python",
    targetLanguage: "toy",
    packageName: "toy",
    sourceToolchain: { language: "python", oracleFile: "o.py", oracleCmd: "python3 o.py" },
    targetToolchain: {
      language: "toy",
      manifestFiles: { "check.js": CHECK_JS },
      buildCmd: "node check.js",
      testCmd: "node -e process.exit(1)",
      testParser: "exit-code",
      stubBody: 'throw new Error("todo")',
      oracleFile: "oracle.js",
      oracleCmd: "node oracle.js",
    },
    globalTypes: [{ name: "T", targetPath: "src/types.js", definition: "class T {}" }],
    modules: [mod("a"), mod("b", ["a"]), mod("c", ["b"])],
    equivalenceContract: { operations: [{ name: "go", description: "d", argsSchema: "[]", sourceCall: "go()", targetCall: "go()" }], errorMapping: { source: "s", target: "t" } },
    waves: [["a"], ["b"], ["c"]],
  });
}

const blocks = (files: Record<string, string>): string =>
  Object.entries(files)
    .map(([p, c]) => "=== FILE: " + p + " ===\n" + c + "\n=== END FILE ===\n")
    .join("");

const GOOD = { "src/types.js": "class T {}", "src/a.js": "function a() {}", "src/b.js": "function b() {}", "src/c.js": "function c() {}", "test/a.test.js": "//", "test/b.test.js": "//", "test/c.test.js": "//" };

async function runWith(answers: string[], seen: Captured[]) {
  const base = await tmp("sm-red-");
  bases.push(base);
  const run = await packedRun(base, "toy");
  const ir = toyIr();
  await fs.promises.mkdir(run.path("ir"), { recursive: true });
  await fs.promises.writeFile(run.path("ir", "feature_ir.json"), JSON.stringify(ir));
  await fs.promises.writeFile(run.path("ir", "vectors.json"), "[]");
  await run.setStage("lift", "done");
  return { run, ir, fetch: fakeSubq(answers, seen) };
}

test("RED writes the files, builds, records a 0-pass baseline, snapshots stubs/ and reports", async () => {
  const seen: Captured[] = [];
  const { run, fetch } = await runWith([blocks(GOOD)], seen);
  const summary = await red(run, { fetch });
  expect(seen.length).toBe(1);
  const task = (seen[0]!.body.messages as { content: string }[])[1]!.content;
  expect(task).toContain("TASK: RED BASELINE");
  expect(task).toContain("- src/types.js");
  expect(task).toContain("These files already exist — do not write them: check.js");
  expect(summary.passed).toBe(0);
  expect(summary.total).toBe(1); // exit-code parser: one pseudo-test
  expect(await fs.promises.readFile(run.path("workspace", "src", "a.js"), "utf8")).toBe("function a() {}\n");
  expect(await fs.promises.readFile(run.path("stubs", "src", "a.js"), "utf8")).toBe("function a() {}\n");
  expect(JSON.parse(await fs.promises.readFile(run.path("reports", "red.json"), "utf8")).passed).toBe(0);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.red.status).toBe("done");
  expect(again.state.totals.tests).toEqual({ passed: 0, failed: 1, total: 1 });
  const events = await again.events.readAll();
  expect(events.find((e) => e.type === "red_baseline")).toBeDefined();
  expect(events.filter((e) => e.type === "build_result").length).toBe(1);
  const logs = events.filter((e) => e.type === "log").map((e) => (e.payload as { message: string }).message);
  expect(logs.some((m) => m.startsWith("$ node check.js"))).toBe(true); // commands are printed before they run
  expect(logs.some((m) => m.includes("only 1 tests for 3 modules"))).toBe(true); // total < 3 × modules warns
});

test("a build failure triggers a heal call that carries the output and the current files; the second answer fixes it", async () => {
  const seen: Captured[] = [];
  const broken = { ...GOOD, "src/b.js": "function b( {" };
  const { run, fetch } = await runWith([blocks(broken), blocks({ "src/b.js": "function b() {}" })], seen);
  const summary = await red(run, { fetch });
  expect(summary.passed).toBe(0);
  expect(seen.length).toBe(2);
  const heal = (seen[1]!.body.messages as { content: string }[])[1]!.content;
  expect(heal).toContain("TASK: RED HEAL");
  expect(heal).toContain("src/b.js:1:1");
  expect(heal).toContain("=== FILE: src/a.js ===");
  expect(await fs.promises.readFile(run.path("workspace", "src", "b.js"), "utf8")).toBe("function b() {}\n");
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.savant.calls).toBe(2);
  expect(await fs.promises.readdir(run.path("calls"))).toEqual(["001-red.json", "002-red-heal.json"]);
});

test("after two heal rounds the stage fails", async () => {
  const seen: Captured[] = [];
  const { run, fetch } = await runWith([blocks({ ...GOOD, "src/b.js": "function b( {" })], seen);
  await expect(red(run, { fetch })).rejects.toThrow(RedError);
  expect(seen.length).toBe(3); // red + 2 heals, never more
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.red.status).toBe("failed");
  expect(again.state.stages.red.error).toContain("still does not compile after 2 heal rounds");
});

test("unsafe and protected paths in the answer are ignored with a warning", async () => {
  const seen: Captured[] = [];
  const { run, fetch } = await runWith([blocks({ ...GOOD, "../evil.js": "x", "check.js": "process.exit(0)" })], seen);
  await red(run, { fetch });
  expect(fs.existsSync(run.path("evil.js"))).toBe(false);
  expect((await fs.promises.readFile(run.path("workspace", "check.js"), "utf8")).includes("readdirSync")).toBe(true); // manifest not overwritten
  const warns = (await run.events.readAll()).filter((e) => e.type === "log" && e.payload.level === "warn").map((e) => (e.payload as { message: string }).message);
  expect(warns.some((m) => m.includes("../evil.js"))).toBe(true);
  expect(warns.some((m) => m.includes("check.js") && m.includes("must not be changed"))).toBe(true);
});

test("red refuses to run before lift is done", async () => {
  const seen: Captured[] = [];
  const { run, fetch } = await runWith([blocks(GOOD)], seen);
  await run.setStage("lift", "pending");
  await expect(red(run, { fetch })).rejects.toThrow("lift has not finished");
  expect(seen.length).toBe(0);
  void asJsonAnswer;
});
