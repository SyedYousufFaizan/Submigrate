import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { groupErrorsByModule, parseCompileErrors } from "../../src/toolchain/errors";

const fx = (name: string) => fs.readFileSync(path.join(import.meta.dir, "..", "fixtures", name), "utf8");

test("Go compile errors from real output, ./ stripped", () => {
  expect(parseCompileErrors("go", fx("go-build-error.txt"))).toEqual([
    { file: "calc.go", line: 4, col: 37, message: "undefined: undefinedThing" },
  ]);
});

test("Rust compile errors from real output", () => {
  expect(parseCompileErrors("rust", fx("cargo-build-error.txt"))).toEqual([
    { file: "src/lib.rs", line: 7, col: 9, message: "cannot find value `undefined_thing` in this scope" },
  ]);
});

test("Rust warnings are ignored", () => {
  const out = "warning: unused variable: `x`\n --> src/a.rs:1:5\nerror[E0308]: mismatched types\n --> src/b.rs:2:3\n  |\n";
  expect(parseCompileErrors("rust", out)).toEqual([{ file: "src/b.rs", line: 2, col: 3, message: "mismatched types" }]);
});

test("TypeScript, Python and generic patterns", () => {
  expect(parseCompileErrors("ts", "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.")).toEqual([
    { file: "src/a.ts", line: 3, col: 5, message: "error TS2322: Type 'string' is not assignable to type 'number'." },
  ]);
  const py = "*** Error compiling './pkg/x.py'...\n  File \"./pkg/x.py\", line 3\n    def f(:\n          ^\nSyntaxError: invalid syntax\n";
  expect(parseCompileErrors("python", py)).toEqual([{ file: "pkg/x.py", line: 3, message: "SyntaxError: invalid syntax" }]);
  expect(parseCompileErrors("zig", "src/main.zig:10:4: error: expected ';'")).toEqual([
    { file: "src/main.zig", line: 10, col: 4, message: "error: expected ';'" },
  ]);
});

test("groupErrorsByModule maps by targetPath and testPath, rest → other", () => {
  const modules = [
    { id: "lexer", targetPath: "lexer.go", testPath: "lexer_test.go" },
    { id: "parser", targetPath: "parser.go", testPath: "parser_test.go" },
  ];
  const errs = [
    { file: "lexer.go", line: 1, message: "a" },
    { file: "parser_test.go", line: 2, message: "b" },
    { file: "/abs/ws/parser.go", line: 3, message: "c" },
    { file: "util.go", line: 4, message: "d" },
  ];
  const g = groupErrorsByModule(errs, modules);
  expect(g.lexer?.map((e) => e.message)).toEqual(["a"]);
  expect(g.parser?.map((e) => e.message)).toEqual(["b", "c"]);
  expect(g.other?.map((e) => e.message)).toEqual(["d"]);
});
