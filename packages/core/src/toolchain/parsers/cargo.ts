// cargo test (SPEC §11.4): "test name ... ok|FAILED|ignored" lines; doc-tests skipped.
import type { ParsedTest, ParsedTestRun } from "@submigrate/schemas";
import { finalize, lastLines } from "./common";

const RESULT = /^test (\S+) \.\.\. (ok|FAILED|ignored)\b/;
const SECTION = /^---- (\S+) (?:stdout|stderr) ----$/;

export function parseCargo(stdout: string, stderr: string, exitCode: number | null): ParsedTestRun {
  const lines = stdout.split(/\r?\n/);
  const tests: ParsedTest[] = [];
  const outputs = new Map<string, string[]>();
  let section: string[] | null = null;
  let inDocTests = false;
  // Crash detection: "running N tests" blocks that end without a "test result:" line.
  let expected = 0;
  let reported = 0;
  let blockOpen = false;
  let unreported = 0;

  const closeBlock = (crashed: boolean) => {
    if (blockOpen && crashed && reported < expected) {
      for (let i = reported; i < expected; i++) {
        unreported++;
        tests.push({ name: "unreported_test_" + unreported, status: "fail", output: "the test binary crashed before this test reported" });
      }
    }
    blockOpen = false;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (/^\s*Doc-tests\b/.test(line)) inDocTests = true;
    const run = /^running (\d+) tests?$/.exec(line);
    if (run) {
      closeBlock(true);
      expected = Number(run[1]);
      reported = 0;
      blockOpen = true;
      section = null;
      continue;
    }
    if (line.startsWith("test result:")) {
      closeBlock(false);
      section = null;
      inDocTests = false;
      continue;
    }
    const sec = SECTION.exec(line);
    if (sec) {
      section = [];
      outputs.set(sec[1]!, section);
      continue;
    }
    if (section && line === "failures:") {
      section = null;
      continue;
    }
    if (section) {
      section.push(raw);
      continue;
    }
    if (line.startsWith("test ") && line.includes(" ... ")) {
      reported++;
      const m = RESULT.exec(line);
      if (!m || inDocTests) continue; // doc-tests have spaces in their names, so RESULT skips them
      const status = m[2] === "ok" ? "pass" : m[2] === "FAILED" ? "fail" : "skip";
      tests.push({ name: m[1]!, status });
    }
  }
  closeBlock(true);

  for (const t of tests) {
    const out = outputs.get(t.name);
    if (t.status === "fail" && out) {
      while (out.length > 0 && out[0]!.trim() === "") out.shift();
      t.output = lastLines(out);
    }
  }

  let buildFailed = /error(\[\w+\])?: could not compile/.test(stdout + "\n" + stderr);
  if (tests.length === 0 && exitCode !== 0 && exitCode !== null) buildFailed = true;
  return finalize(tests, buildFailed);
}
