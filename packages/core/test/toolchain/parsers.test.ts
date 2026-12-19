import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { parseTestOutput } from "../../src/toolchain/parsers/index";

const fx = (name: string) => fs.readFileSync(path.join(import.meta.dir, "..", "fixtures", name), "utf8");

test("go-json: real output, panic test is a fail and the others still report", () => {
  const run = parseTestOutput("go-json", fx("go-test.jsonl"), "", 1);
  expect(run.total).toBe(3); // the subtest TestCalcAddPass/zero is not counted
  expect(run.passed).toBe(1);
  expect(run.failed).toBe(2);
  expect(run.skipped).toBe(0);
  expect(run.buildFailed).toBe(false);
  const by = Object.fromEntries(run.tests.map((t) => [t.name, t]));
  expect(by.TestCalcAddPass?.status).toBe("pass");
  expect(by.TestCalcAddFail?.status).toBe("fail");
  expect(by.TestCalcAddFail?.output).toContain("Add(2, 2) = 4, want 5");
  expect(by.TestCalcDivPanic?.status).toBe("fail");
  expect(by.TestCalcDivPanic?.output).toContain("panic: submigrate: not implemented");
});

test("go-json: build failure", () => {
  const run = parseTestOutput("go-json", fx("go-test-build-fail.jsonl"), "", 1);
  expect(run.buildFailed).toBe(true);
  expect(run.total).toBe(0);
});

test("go-json: old text build output and a test that never finished", () => {
  const stdout = [
    "FAIL\tcalc [build failed]",
    JSON.stringify({ Action: "run", Package: "p", Test: "TestHang" }),
    JSON.stringify({ Action: "output", Package: "p", Test: "TestHang", Output: "=== RUN   TestHang\n" }),
  ].join("\n");
  const run = parseTestOutput("go-json", stdout, "", 1);
  expect(run.buildFailed).toBe(true);
  expect(run.tests).toEqual([{ name: "TestHang", status: "fail", output: "=== RUN   TestHang" }]);
});

test("go-json: keeps the last 40 output lines", () => {
  const lines = [JSON.stringify({ Action: "run", Package: "p", Test: "TestX" })];
  for (let i = 0; i < 100; i++) lines.push(JSON.stringify({ Action: "output", Package: "p", Test: "TestX", Output: "line " + i + "\n" }));
  lines.push(JSON.stringify({ Action: "fail", Package: "p", Test: "TestX" }));
  const run = parseTestOutput("go-json", lines.join("\n"), "", 1);
  const out = run.tests[0]!.output!.split("\n");
  expect(out.length).toBe(40);
  expect(out[39]).toBe("line 99");
});

test("cargo: real output, todo!() test is a fail, doc-test skipped", () => {
  const run = parseTestOutput("cargo", fx("cargo-test.txt"), "", 101);
  expect(run.total).toBe(3);
  expect(run.passed).toBe(1);
  expect(run.failed).toBe(2);
  expect(run.buildFailed).toBe(false);
  const by = Object.fromEntries(run.tests.map((t) => [t.name, t]));
  expect(by.calc_add_pass?.status).toBe("pass");
  expect(by.calc_add_fail?.status).toBe("fail");
  expect(by.calc_add_fail?.output).toContain("left: 4");
  expect(by.calc_div_todo?.status).toBe("fail");
  expect(by.calc_div_todo?.output).toContain("not yet implemented: submigrate: not implemented");
  expect(run.tests.some((t) => t.name.includes("lib.rs"))).toBe(false);
});

test("cargo: compile error → buildFailed", () => {
  const run = parseTestOutput("cargo", "", fx("cargo-build-error.txt"), 101);
  expect(run.buildFailed).toBe(true);
  expect(run.total).toBe(0);
});

test("cargo: ignored tests and a crashed test binary", () => {
  const stdout = "running 3 tests\ntest a_one ... ok\ntest a_two ... ignored, slow\n";
  const run = parseTestOutput("cargo", stdout, "error: test failed (signal: 6, SIGABRT)", 101);
  expect(run.passed).toBe(1);
  expect(run.skipped).toBe(1);
  expect(run.failed).toBe(1);
  expect(run.total).toBe(3);
});

test("vitest-json", () => {
  const report = {
    testResults: [
      {
        name: "/w/test/lexer.test.ts",
        status: "failed",
        assertionResults: [
          { fullName: "lexer tokens", status: "passed" },
          { fullName: "lexer numbers", status: "failed", failureMessages: ["expected 1 to be 2"] },
          { fullName: "lexer todo", status: "skipped" },
        ],
      },
      { name: "/w/test/parser.test.ts", status: "failed", message: "SyntaxError: bad", assertionResults: [] },
    ],
  };
  const run = parseTestOutput("vitest-json", "some noise\n" + JSON.stringify(report), "", 1);
  expect(run.total).toBe(4);
  expect(run.passed).toBe(1);
  expect(run.failed).toBe(2);
  expect(run.skipped).toBe(1);
  expect(run.tests[1]).toEqual({ name: "/w/test/lexer.test.ts::lexer numbers", status: "fail", output: "expected 1 to be 2" });
  expect(parseTestOutput("vitest-json", "not json", "", 1).buildFailed).toBe(true);
});

test("pytest -rA", () => {
  const stdout = [
    ".F.E",
    "==================================== ERRORS ====================================",
    "_________________________ ERROR at setup of test_c ____________________________",
    "fixture 'nope' not found",
    "=================================== FAILURES ===================================",
    "____________________________________ test_b ____________________________________",
    "    def test_b():",
    ">       assert 1 == 2",
    "E       assert 1 == 2",
    "==================================== PASSES ====================================",
    "=========================== short test summary info ============================",
    "PASSED tests/test_x.py::test_a",
    "PASSED tests/test_y.py::test_d",
    "FAILED tests/test_x.py::test_b - assert 1 == 2",
    "ERROR tests/test_x.py::test_c",
    "SKIPPED [2] tests/test_y.py:10: not today",
    "1 failed, 2 passed, 2 skipped, 1 error in 0.05s",
  ].join("\n");
  const run = parseTestOutput("pytest", stdout, "", 1);
  expect(run.passed).toBe(2);
  expect(run.failed).toBe(2);
  expect(run.skipped).toBe(2);
  expect(run.total).toBe(6);
  expect(run.tests.find((t) => t.name === "tests/test_x.py::test_b")?.output).toContain("assert 1 == 2");
  expect(parseTestOutput("pytest", "", "ImportError: x", 2).buildFailed).toBe(true);
});

test("exit-code", () => {
  expect(parseTestOutput("exit-code", "ok", "", 0)).toEqual({
    total: 1, passed: 1, failed: 0, skipped: 0, buildFailed: false, tests: [{ name: "all-tests", status: "pass" }],
  });
  const bad = parseTestOutput("exit-code", "boom", "", 2);
  expect(bad.passed).toBe(0);
  expect(bad.failed).toBe(1);
  expect(bad.tests[0]?.output).toContain("boom");
});
