import type { ParsedTest, ParsedTestRun } from "@submigrate/schemas";

export const MAX_OUTPUT_LINES = 40;

export function lastLines(lines: string[], n = MAX_OUTPUT_LINES): string {
  const kept = lines.length > n ? lines.slice(lines.length - n) : lines;
  return kept.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
}

export function finalize(tests: ParsedTest[], buildFailed: boolean): ParsedTestRun {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const t of tests) {
    if (t.status === "pass") passed++;
    else if (t.status === "fail") failed++;
    else skipped++;
  }
  return { total: tests.length, passed, failed, skipped, buildFailed, tests };
}
