import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../../src/config";
import { summarizeTests } from "../../src/toolchain/attribution";
import { groupErrorsByModule } from "../../src/toolchain/errors";
import { PRESETS } from "../../src/toolchain/presets";
import { ToolchainRunner } from "../../src/toolchain/runner";

const limits = loadConfig({}).limits;

function tempWorkspace(tag: string): string {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), "submigrate-" + tag + "-"));
  const ws = path.join(run, "workspace");
  fs.mkdirSync(ws, { recursive: true });
  return ws;
}

function put(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

const GO_LIB = `package calc

func Add(a, b int) int { return a + b }

func Div(a, b int) int {
	panic("submigrate: not implemented")
}
`;

const GO_TESTS = `package calc

import "testing"

func TestCalcAddPass(t *testing.T) {
	defer submigrateGuard(t)
	if Add(1, 2) != 3 {
		t.Fatal("Add(1, 2) != 3")
	}
}

func TestCalcAddFail(t *testing.T) {
	defer submigrateGuard(t)
	if Add(2, 2) != 5 {
		t.Errorf("Add(2, 2) = %d, want 5", Add(2, 2))
	}
}

func TestCalcDivPanic(t *testing.T) {
	defer submigrateGuard(t)
	_ = Div(4, 2)
}
`;

const GO_ORACLE = `package main

import (
	"calc"
	"encoding/json"
	"os"
)

type vector struct {
	ID   string \`json:"id"\`
	Args []int  \`json:"args"\`
}

type result struct {
	ID    string \`json:"id"\`
	OK    bool   \`json:"ok"\`
	Value int    \`json:"value"\`
}

func main() {
	var in struct {
		Iterations int      \`json:"iterations"\`
		Vectors    []vector \`json:"vectors"\`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		os.Exit(2)
	}
	out := struct {
		Results    []result \`json:"results"\`
		Iterations int      \`json:"iterations"\`
		ElapsedMs  float64  \`json:"elapsedMs"\`
	}{Iterations: in.Iterations}
	for _, v := range in.Vectors {
		out.Results = append(out.Results, result{ID: v.ID, OK: true, Value: calc.Add(v.Args[0], v.Args[1])})
	}
	json.NewEncoder(os.Stdout).Encode(out)
}
`;

test(
  "Go end to end: manifests + guard, build, test counts, compile errors, oracle",
  async () => {
    const ws = tempWorkspace("go");
    const spec = PRESETS.go.toolchain("calc");
    const seen: string[] = [];
    const runner = new ToolchainRunner(spec, ws, limits, { onCommand: (c) => seen.push(c) });

    expect(await runner.writeManifests()).toEqual(["go.mod"]);
    expect(await runner.writeGuard(PRESETS.go, "calc")).toBe("submigrate_guard_test.go");
    expect(fs.readFileSync(path.join(ws, "go.mod"), "utf8")).toBe("module calc\n\ngo 1.22\n");
    put(ws, "calc.go", GO_LIB);
    put(ws, "calc_test.go", GO_TESTS);

    const b = await runner.build();
    expect(b.ok).toBe(true);
    expect(b.errors).toEqual([]);

    const t = await runner.test();
    expect(t.buildFailed).toBe(false);
    expect(t.total).toBe(3);
    expect(t.passed).toBe(1);
    expect(t.failed).toBe(2);
    expect(t.exitCode).toBe(1);
    const summary = summarizeTests(t, [{ id: "calc", testNamePrefix: "TestCalc", testPath: "calc_test.go" }]);
    expect(summary.byModule).toEqual({ calc: { passed: 1, total: 3 } });
    expect(seen).toEqual([spec.buildCmd, spec.testCmd]);

    // compile error → mapped to the right file and module
    put(ws, "calc.go", GO_LIB.replace("return a + b", "return a + nope"));
    const bad = await runner.build();
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.errors[0]!.file).toBe("calc.go");
    expect(bad.errors[0]!.line).toBe(3);
    expect(bad.errors[0]!.message).toContain("undefined: nope");
    const grouped = groupErrorsByModule(bad.errors, [{ id: "calc", targetPath: "calc.go", testPath: "calc_test.go" }]);
    expect(Object.keys(grouped)).toEqual(["calc"]);
    const badTests = await runner.test();
    expect(badTests.buildFailed).toBe(true);

    // oracle: stdin JSON → one OracleOutput object
    put(ws, "calc.go", GO_LIB);
    put(ws, spec.oracleFile, GO_ORACLE);
    const o = await runner.runOracle(spec.oracleCmd, {
      iterations: 1,
      vectors: [{ id: "v1", op: "add", args: [2, 3], why: "basic" }],
    });
    expect(o.error).toBeUndefined();
    expect(o.exitCode).toBe(0);
    expect(o.output?.results).toEqual([{ id: "v1", ok: true, value: 5 }]);
  },
  120_000,
);

test("runOracle reports bad output, and rejected commands don't throw", async () => {
  const ws = tempWorkspace("oracle");
  const spec = PRESETS.go.toolchain("calc");
  const runner = new ToolchainRunner(spec, ws, limits);
  const notJson = await runner.runOracle('bun -e "console.log(123)"', { iterations: 1, vectors: [] });
  expect(notJson.output).toBeNull();
  expect(notJson.error).toContain("schema");
  const noisy = await runner.runOracle(
    'bun -e "console.log(String.fromCharCode(119,97,114,110)); console.log(JSON.stringify({results: [], iterations: 1, elapsedMs: 2}))"',
    { iterations: 1, vectors: [] },
  );
  expect(noisy.output).toEqual({ results: [], iterations: 1, elapsedMs: 2 });
  const crash = await runner.runOracle('bun -e "process.exit(3)"', { iterations: 1, vectors: [] });
  expect(crash.output).toBeNull();
  expect(crash.exitCode).toBe(3);
  expect(crash.error).toContain("code 3");
  const rejected = new ToolchainRunner({ ...spec, buildCmd: "rm -rf x", testCmd: "curl evil" }, ws, limits);
  const b = await rejected.build();
  expect(b.ok).toBe(false);
  expect(b.output).toContain("not allowed");
  const t = await rejected.test();
  expect(t.buildFailed).toBe(true);
  const evil = new ToolchainRunner({ ...spec, manifestFiles: { "../evil.txt": "x" } }, ws, limits);
  await expect(evil.writeManifests()).rejects.toThrow();
  const outside = new ToolchainRunner(spec, ws, limits);
  const r = await outside.runOracle("bun --version", { iterations: 1, vectors: [] }, { cwd: os.homedir() });
  expect(r.error).toContain("outside the allowed root");
}, 30_000);

const RS_LIB = `pub fn add(a: i64, b: i64) -> i64 {
    a + b
}

pub fn div(_a: i64, _b: i64) -> i64 {
    todo!("submigrate: not implemented")
}
`;

const RS_TESTS = `use calc::{add, div};

#[test]
fn calc_add_pass() {
    assert_eq!(add(1, 2), 3);
}

#[test]
fn calc_add_fail() {
    assert_eq!(add(2, 2), 5);
}

#[test]
fn calc_div_todo() {
    assert_eq!(div(4, 2), 2);
}
`;

test(
  "Rust end to end: preset Cargo.toml, build, test counts, compile errors",
  async () => {
    const ws = tempWorkspace("rust");
    const spec = PRESETS.rust.toolchain("calc");
    const runner = new ToolchainRunner(spec, ws, limits);
    expect(await runner.writeManifests()).toEqual(["Cargo.toml"]);
    expect(await runner.writeGuard(PRESETS.rust, "calc")).toBeNull();
    put(ws, "src/lib.rs", RS_LIB);
    put(ws, "tests/calc_test.rs", RS_TESTS);

    const b = await runner.build();
    if (!b.ok) console.error(b.output);
    expect(b.ok).toBe(true);

    const t = await runner.test();
    expect(t.buildFailed).toBe(false);
    expect(t.total).toBe(3);
    expect(t.passed).toBe(1);
    expect(t.failed).toBe(2);

    put(ws, "src/lib.rs", RS_LIB.replace("a + b", "a + nope"));
    const bad = await runner.build();
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatchObject({ file: "src/lib.rs", line: 2, col: 9 });
  },
  120_000,
);
