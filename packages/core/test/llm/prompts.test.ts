import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { FeatureIR } from "@submigrate/schemas";
import { SYSTEM_PROMPT } from "../../src/llm/system-prompt";
import { liftRepairTask, liftTask, oracleHealTask, oraclesTask, redFileList, redHealTask, redTask } from "../../src/llm/prompts";
import { getPreset } from "../../src/toolchain/presets";

const go = getPreset("go")!;

function ir(): FeatureIR {
  const t = go.toolchain("demo");
  return FeatureIR.parse({
    projectName: "demo",
    summary: "A demo.",
    sourceLanguage: "python",
    targetLanguage: "go",
    packageName: "demo",
    sourceToolchain: { language: "python", oracleFile: "submigrate_oracle_source.py", oracleCmd: "python3 submigrate_oracle_source.py", env: { PYTHONPATH: "<sourceDir>" } },
    targetToolchain: t,
    globalTypes: [{ name: "Token", targetPath: "types.go", definition: "type Token struct{ Kind string }" }],
    modules: [
      { id: "lexer", title: "Lexer", targetPath: "lexer.go", testPath: "lexer_test.go", testNamePrefix: "TestLexer", publicSignatures: ["func Lex(s string) []Token"] },
      { id: "parser", title: "Parser", targetPath: "parser.go", testPath: "parser_test.go", testNamePrefix: "TestParser", dependsOn: ["lexer"], publicSignatures: ["func Parse(s string) (Node, error)"] },
    ],
    equivalenceContract: {
      operations: [{ name: "search", description: "d", argsSchema: "[string, any]", sourceCall: "jmespath.search(args[0], args[1])", targetCall: "demo.Search(args[0], args[1])" }],
      errorCategories: ["parse", "type"],
      errorMapping: { source: "exception class name", target: "typed error" },
      notes: ["numbers are float64"],
    },
    waves: [["lexer"], ["parser"]],
  });
}

test("the system prompt is exactly the text of SPEC §14.1", () => {
  const spec = fs.readFileSync(path.join(import.meta.dir, "../../../../docs/SPEC.md"), "utf8");
  const i = spec.indexOf("### 14.1 Frozen system prompt");
  const fence = spec.indexOf("```text\n", i);
  const end = spec.indexOf("\n```", fence + 8);
  expect(SYSTEM_PROMPT).toBe(spec.slice(fence + 8, end));
});

test("liftTask snapshot (Go preset, python source)", () => {
  expect(
    liftTask({ sourceLanguage: "python", targetLanguage: "go", preset: go, hostToolchains: [{ name: "go", version: "go version go1.22 linux/amd64" }, { name: "python3", version: "Python 3.12.1" }] }),
  ).toMatchSnapshot();
});

test("liftTask without a preset asks for both toolchains", () => {
  const t = liftTask({ sourceLanguage: "python", targetLanguage: "zig", framework: "std", hostToolchains: [] });
  expect(t).toContain("to zig (std)");
  expect(t).toContain("No preset exists for zig");
  expect(t).toContain('"buildCmd": string');
  expect(t).toContain("(none detected)");
  expect(t.startsWith("TASK: LIFT\n")).toBe(true);
});

test("redTask snapshot (Go preset)", () => {
  expect(redTask({ ir: ir(), preset: go, existingFiles: ["go.mod", "submigrate_guard_test.go"] })).toMatchSnapshot();
});

test("redTask lists every file once and carries the preset rules", () => {
  const t = redTask({ ir: ir(), preset: go, existingFiles: ["go.mod"] });
  expect(t).toContain("defer submigrateGuard(t)");
  expect(t).toContain('panic("submigrate: not implemented")');
  expect(t).toContain("go test -count=1 -run ^$ ./...");
  expect(redFileList(ir(), go)).toEqual(["types.go", "lexer.go", "lexer_test.go", "parser.go", "parser_test.go"]);
  expect(redFileList(ir(), getPreset("rust"))).toContain("src/lib.rs");
});

test("repair, heal and oracle prompts carry what the model needs", () => {
  expect(liftRepairTask(["modules.0.id: Invalid"], '{"old":1}')).toBe(
    'TASK: LIFT REPAIR\nYour previous answer was:\n{"old":1}\n\nYour JSON failed validation:\n- modules.0.id: Invalid\nOutput the complete corrected JSON object (same shape, including vectors) inside a single json code fence.',
  );
  const heal = redHealTask({ buildCmd: "go build", buildOutput: "x".repeat(60_000) + "ERR", currentFiles: [{ path: "a.go", content: "package a\n" }], round: 1 });
  expect(heal).toContain("(round 1)");
  expect(heal.endsWith("(whole file, no diffs). Keep every signature from the blueprint and keep the stub bodies as stubs.")).toBe(true);
  expect(heal).toContain("ERR");
  expect(heal.length).toBeLessThan(60_000);
  const o = oraclesTask(ir());
  expect(o).toContain("file oracle/submigrate_oracle_source.py");
  expect(o).toContain("jmespath.search(args[0], args[1])");
  expect(o).toContain("file cmd/submigrate_oracle/main.go");
  expect(o).toContain("func Lex(s string) []Token");
  const oh = oracleHealTask({ ir: ir(), failures: [{ which: "target", cmd: "go run ./cmd/submigrate_oracle", output: "boom" }], currentFiles: [{ path: "cmd/submigrate_oracle/main.go", content: "package main\n" }] });
  expect(oh).toContain("The target oracle failed when run as `go run ./cmd/submigrate_oracle`");
  expect(oh).toContain("boom");
});
