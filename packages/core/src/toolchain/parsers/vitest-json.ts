// vitest --reporter=json (SPEC §11.4). Test names are "<file>::<fullName>" so attribution can use the file part.
import type { ParsedTest, ParsedTestRun } from "@submigrate/schemas";
import { finalize, lastLines } from "./common";

interface VitestAssertion {
  fullName?: string;
  title?: string;
  status?: string;
  failureMessages?: string[];
}
interface VitestFile {
  name?: string;
  status?: string;
  message?: string;
  assertionResults?: VitestAssertion[];
}
interface VitestReport {
  testResults?: VitestFile[];
}

function extractJson(stdout: string): VitestReport | null {
  const s = stdout.trim();
  try {
    return JSON.parse(s) as VitestReport;
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try {
      return JSON.parse(s.slice(a, b + 1)) as VitestReport;
    } catch {
      return null;
    }
  }
}

export function parseVitestJson(stdout: string, _stderr: string, exitCode: number | null): ParsedTestRun {
  const json = extractJson(stdout);
  if (!json || !Array.isArray(json.testResults)) return finalize([], exitCode !== 0 && exitCode !== null);
  const tests: ParsedTest[] = [];
  for (const f of json.testResults) {
    const file = f.name ?? "unknown";
    const results = f.assertionResults ?? [];
    if (results.length === 0 && f.status === "failed") {
      tests.push({ name: file + "::(file failed to load)", status: "fail", output: lastLines((f.message ?? "").split("\n")) });
      continue;
    }
    for (const a of results) {
      const status = a.status === "passed" ? "pass" : a.status === "failed" ? "fail" : "skip";
      const t: ParsedTest = { name: file + "::" + (a.fullName ?? a.title ?? "?"), status };
      if (status === "fail" && a.failureMessages?.length) t.output = lastLines(a.failureMessages.join("\n").split("\n"));
      tests.push(t);
    }
  }
  return finalize(tests, false);
}
