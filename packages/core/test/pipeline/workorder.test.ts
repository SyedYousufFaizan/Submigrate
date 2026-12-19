import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import { WorkOrder } from "@submigrate/schemas";
import { buildWorkOrder, extractTestNames, loadWorkOrder, WORK_ORDER_HARD_CAP_TOKENS } from "../../src/pipeline/workorder";
import { makeRun, sampleIr, tmpDir } from "./helpers";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await fs.promises.rm(d, { recursive: true, force: true });
});

const ir = sampleIr();
const SECTIONS = [
  "## Goal", "## You may write", "## Public API (locked — keep exactly)", "## Shared types (locked)", "## Behavior rules",
  "## Edge cases from human tests", "## Git history hazards", "## Untested behaviors to preserve", "## Cross-language notes",
  "## Dependencies (already implemented — read them with read_file)", "## Current stub", "## Tests you must pass (read-only)", "## Original source",
];

test("a small work order has every section and validates as a WorkOrder", () => {
  const wo = buildWorkOrder({
    ir,
    moduleId: "add",
    wave: 1,
    stub: "package demo\n\nfunc Add(a, b int) int { panic(\"todo\") }\n",
    testFile: "package demo\nfunc TestAddBasic(t *testing.T) {}\n",
    sources: [{ path: "lib/util.py", content: "def add(a, b):\n    return a + b\n" }],
  });
  expect(() => WorkOrder.parse({ moduleId: wo.moduleId, wave: wo.wave, text: wo.text, estTokens: wo.estTokens, allowedWritePaths: wo.allowedWritePaths })).not.toThrow();
  expect(wo.allowedWritePaths).toEqual(["demo/add.go"]);
  expect(wo.dropped).toEqual([]);
  for (const s of SECTIONS) expect(wo.text).toContain(s);
  expect(wo.text).toContain("# Work order: module add — Addition (wave 1)");
  expect(wo.text).toContain("- base: demo/base.go — func Base() int");
  expect(wo.text).toContain("type Result struct { Value int }");
  expect(wo.text).toContain("def add(a, b):");
  expect(wo.estTokens).toBeLessThan(2_000);
  expect(wo.estTokens).toBe(Math.ceil(wo.text.length / 4));
});

test("original source over 12K est. tokens is listed by path, not inlined", () => {
  const big = "x = 1\n".repeat(9_000); // ~13.5K est. tokens
  const wo = buildWorkOrder({ ir, moduleId: "add", wave: 1, stub: "package demo\n", testFile: "package demo\n", sources: [{ path: "lib/util.py", content: big }] });
  expect(wo.dropped).toEqual(["source"]);
  expect(wo.text).not.toContain("x = 1");
  expect(wo.text).toContain("- lib/util.py\nToo large to include: use read_file with the source/ prefix");
  expect(wo.text).toContain("package demo"); // stub and tests are still there
});

test("over the hard cap: drops the original source first, then the tests", () => {
  // source of ~10K est. tokens is inlined (≤ 12K); a ~12K-token test file pushes the total over a 20K cap
  const src = "s = 1\n".repeat(6_500);
  const tests = "func TestAddBasic(t *testing.T) {\n\tt.Log(\"a\")\n}\n".repeat(1_400) + "func TestAddLast(t *testing.T) {}\n";
  const opts = { ir, moduleId: "add", wave: 1, stub: "package demo\n", testFile: tests, sources: [{ path: "lib/util.py", content: src }] };

  const full = buildWorkOrder({ ...opts, hardCapTokens: 1_000_000 });
  expect(full.dropped).toEqual([]);
  expect(full.estTokens).toBeGreaterThan(WORK_ORDER_HARD_CAP_TOKENS - 1);

  const noSource = buildWorkOrder({ ...opts, hardCapTokens: full.estTokens - 100 });
  expect(noSource.dropped).toEqual(["source"]);
  expect(noSource.text).toContain("func TestAddLast"); // tests kept
  expect(noSource.text).not.toContain("s = 1");

  const noTests = buildWorkOrder({ ...opts, hardCapTokens: 3_000 });
  expect(noTests.dropped).toEqual(["source", "tests"]);
  expect(noTests.text).not.toContain("s = 1");
  expect(noTests.text).not.toContain("t.Log");
  expect(noTests.text).toContain("demo/add_test.go is too large to include");
  expect(noTests.text).toContain("- TestAddBasic\n- TestAddLast");
  expect(noTests.estTokens).toBeLessThan(full.estTokens);
});

test("default cap is 20K est. tokens", () => {
  const tests = "func TestAddBasic(t *testing.T) {\n\tt.Log(\"a\")\n}\n".repeat(2_500);
  const wo = buildWorkOrder({ ir, moduleId: "add", wave: 1, stub: "package demo\n", testFile: tests, sources: [] });
  expect(wo.dropped).toEqual(["tests"]);
  expect(wo.estTokens).toBeLessThan(WORK_ORDER_HARD_CAP_TOKENS);
});

test("unknown module or dependency throws", () => {
  expect(() => buildWorkOrder({ ir, moduleId: "nope", wave: 0, stub: "", testFile: "", sources: [] })).toThrow("module not in blueprint: nope");
});

test("extractTestNames", () => {
  expect(extractTestNames("func TestA(t *testing.T) {}\nfunc helper() {}\nfunc TestB(t *testing.T) {}")).toEqual(["TestA", "TestB"]);
  expect(extractTestNames("def test_one():\n  pass\nclass T:\n  def test_two(self): pass")).toEqual(["test_one", "test_two"]);
  expect(extractTestNames("#[test]\nfn parses_ok() {}\n#[test]\n#[should_panic]\npub fn bad_input() {}")).toEqual(["parses_ok", "bad_input"]);
  expect(extractTestNames("describe('x', () => {\n  it('adds two', () => {});\n  test.only(\"subtracts\", () => {});\n});")).toEqual(["adds two", "subtracts"]);
});

test("loadWorkOrder reads the stub, tests and original source from the run folder", async () => {
  const base = await tmpDir("wo-");
  dirs.push(base);
  const run = await makeRun(base);
  const wo = await loadWorkOrder(run, ir, "add", 1);
  expect(wo.text).toContain("func Add(a, b int) int { panic(\"todo\") }");
  expect(wo.text).toContain("func TestAddNeg");
  expect(wo.text).toContain("def add(a, b):\n    return a + b"); // lib/util.py from the input repo
  expect(wo.dropped).toEqual([]);
  // a module whose files don't exist yet still gets an order (empty stub, missing source left out)
  const wo2 = await loadWorkOrder(run, ir, "base", 0);
  expect(wo2.text).toContain("## Current stub\n### demo/base.go\n```\n```");
});
