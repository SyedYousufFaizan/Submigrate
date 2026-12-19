// Unknown runners (SPEC §11.4, D8): one pseudo-test, pass/fail from the exit code.
import type { ParsedTestRun } from "@submigrate/schemas";
import { finalize, lastLines } from "./common";

export function parseExitCode(stdout: string, stderr: string, exitCode: number | null): ParsedTestRun {
  const ok = exitCode === 0;
  const run = finalize([{ name: "all-tests", status: ok ? "pass" : "fail" }], false);
  if (!ok) run.tests[0]!.output = lastLines((stdout + "\n" + stderr).split(/\r?\n/));
  return run;
}
