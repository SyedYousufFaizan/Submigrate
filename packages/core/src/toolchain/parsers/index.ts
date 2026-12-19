// Test-output parsers (SPEC §11.4).
import type { ParsedTestRun, TestParserId } from "@submigrate/schemas";
import { parseCargo } from "./cargo";
import { parseExitCode } from "./exit-code";
import { parseGoJson } from "./go-json";
import { parsePytest } from "./pytest";
import { parseVitestJson } from "./vitest-json";

export { parseCargo, parseExitCode, parseGoJson, parsePytest, parseVitestJson };

export function parseTestOutput(parser: TestParserId, stdout: string, stderr: string, exitCode: number | null): ParsedTestRun {
  switch (parser) {
    case "go-json":
      return parseGoJson(stdout, stderr, exitCode);
    case "cargo":
      return parseCargo(stdout, stderr, exitCode);
    case "vitest-json":
      return parseVitestJson(stdout, stderr, exitCode);
    case "pytest":
      return parsePytest(stdout, stderr, exitCode);
    case "exit-code":
      return parseExitCode(stdout, stderr, exitCode);
  }
}
