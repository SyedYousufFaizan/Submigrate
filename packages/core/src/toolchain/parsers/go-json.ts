// go test -json (SPEC §11.4): top-level tests only, last 40 output lines per test.
import type { ParsedTest, ParsedTestRun } from "@submigrate/schemas";
import { finalize, lastLines } from "./common";

interface GoEvent {
  Action?: string;
  Package?: string;
  ImportPath?: string;
  Test?: string;
  Output?: string;
  FailedBuild?: string;
}

const BUILD_FAILED = /\[(build|setup) failed\]/;

export function parseGoJson(stdout: string, stderr: string, exitCode: number | null): ParsedTestRun {
  const order: string[] = [];
  const byKey = new Map<string, { name: string; status?: ParsedTest["status"]; lines: string[] }>();
  let buildFailed = false;

  const get = (pkg: string, name: string) => {
    const key = pkg + " " + name; // neither contains spaces
    let t = byKey.get(key);
    if (!t) {
      t = { name, lines: [] };
      byKey.set(key, t);
      order.push(key);
    }
    return t;
  };

  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let ev: GoEvent;
    try {
      ev = JSON.parse(s) as GoEvent;
    } catch {
      if (BUILD_FAILED.test(s)) buildFailed = true;
      continue;
    }
    if (!ev || typeof ev !== "object") continue;
    const action = ev.Action ?? "";
    if (action === "build-fail") {
      buildFailed = true;
      continue;
    }
    if (action === "build-output") continue;
    if (!ev.Test) {
      if (action === "fail" && ev.FailedBuild) buildFailed = true;
      if (action === "output" && ev.Output && BUILD_FAILED.test(ev.Output)) buildFailed = true;
      continue;
    }
    const top = ev.Test.split("/")[0]!;
    const t = get(ev.Package ?? "", top);
    if (action === "output" && ev.Output !== undefined) {
      t.lines.push(...ev.Output.replace(/\n$/, "").split("\n"));
      if (t.lines.length > 200) t.lines.splice(0, t.lines.length - 200);
      continue;
    }
    if (ev.Test.includes("/")) continue; // subtests don't count
    if (action === "pass") t.status = "pass";
    else if (action === "fail") t.status = "fail";
    else if (action === "skip") t.status = "skip";
  }

  if (BUILD_FAILED.test(stderr)) buildFailed = true;

  const tests: ParsedTest[] = [];
  for (const key of order) {
    const t = byKey.get(key)!;
    // A test that started but never finished (crash, timeout) counts as a failure.
    const status = t.status ?? "fail";
    const test: ParsedTest = { name: t.name, status };
    if (status === "fail" && t.lines.length > 0) test.output = lastLines(t.lines);
    tests.push(test);
  }
  // Nothing ran and the command failed: the code did not build (or go could not start).
  if (tests.length === 0 && exitCode !== 0 && exitCode !== null) buildFailed = true;
  return finalize(tests, buildFailed);
}
