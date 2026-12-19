import { expect, test } from "bun:test";
import type { ParsedTestRun } from "@submigrate/schemas";
import { attributeTest, summarizeTests } from "../../src/toolchain/attribution";

const modules = [
  { id: "lexer", testNamePrefix: "TestLexer", testPath: "lexer_test.go" },
  { id: "lexer_num", testNamePrefix: "TestLexerNumber", testPath: "lexer_number_test.go" },
  { id: "parser", testNamePrefix: "TestParser", testPath: "parser_test.go" },
];

test("longest matching prefix wins; unmatched → other", () => {
  const run: ParsedTestRun = {
    total: 5, passed: 3, failed: 1, skipped: 1, buildFailed: false,
    tests: [
      { name: "TestLexerIdent", status: "pass" },
      { name: "TestLexerNumberFloat", status: "fail" },
      { name: "TestLexerNumberInt", status: "pass" },
      { name: "TestParserBasic", status: "pass" },
      { name: "TestSomethingElse", status: "skip" },
    ],
  };
  expect(summarizeTests(run, modules)).toEqual({
    total: 5,
    passed: 3,
    failed: 1,
    byModule: {
      lexer: { passed: 1, total: 1 },
      lexer_num: { passed: 1, total: 2 },
      parser: { passed: 1, total: 1 },
      other: { passed: 0, total: 1 },
    },
  });
});

test("pytest / vitest names use the file part", () => {
  const py = [{ id: "lexer", testNamePrefix: "lexer", testPath: "tests/test_lexer.py" }];
  expect(attributeTest("tests/test_lexer.py::test_tokens", py)).toBe("lexer");
  const vt = [{ id: "parser", testNamePrefix: "zzz", testPath: "test/parser.test.ts" }];
  expect(attributeTest("/abs/ws/test/parser.test.ts::parser handles x", vt)).toBe("parser");
});

test("cargo names match by prefix on the leaf", () => {
  const rs = [{ id: "lexer", testNamePrefix: "lexer_", testPath: "tests/lexer_test.rs" }];
  expect(attributeTest("lexer_numbers", rs)).toBe("lexer");
  expect(attributeTest("tests::lexer_numbers", rs)).toBe("lexer");
  expect(attributeTest("parser_x", rs)).toBeUndefined();
});
