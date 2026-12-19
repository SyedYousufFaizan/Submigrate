// pytest -rA (SPEC §11.4): "PASSED|FAILED|ERROR <nodeid>" summary lines.
import type { ParsedTest, ParsedTestRun } from "@submigrate/schemas";
import { finalize, lastLines } from "./common";

const LINE = /^(PASSED|FAILED|ERROR|XFAIL|XPASS) (\S+)/;
const SKIPPED = /^SKIPPED \[(\d+)\] (\S+?):\d+/;
const HEADER = /^_{3,} (.+?) _{3,}$/;

export function parsePytest(stdout: string, stderr: string, exitCode: number | null): ParsedTestRun {
  const lines = stdout.split(/\r?\n/);
  const sections = new Map<string, string[]>();
  let cur: string[] | null = null;
  const tests: ParsedTest[] = [];
  const seen = new Set<string>();

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (/^=+ .* =+$/.test(line)) {
      cur = null;
      continue;
    }
    const h = HEADER.exec(line);
    if (h) {
      cur = [];
      sections.set(h[1]!.trim(), cur);
      continue;
    }
    const m = LINE.exec(line);
    if (m) {
      cur = null;
      const id = m[2]!;
      const key = m[1] + " " + id;
      if (seen.has(key)) continue;
      seen.add(key);
      const status = m[1] === "PASSED" || m[1] === "XPASS" ? "pass" : m[1] === "XFAIL" ? "skip" : "fail";
      tests.push({ name: id, status });
      continue;
    }
    const s = SKIPPED.exec(line);
    if (s) {
      cur = null;
      const n = Number(s[1]);
      for (let i = 0; i < n; i++) tests.push({ name: s[2]! + "::skipped_" + (i + 1), status: "skip" });
      continue;
    }
    if (cur) cur.push(raw);
  }

  for (const t of tests) {
    if (t.status !== "fail") continue;
    const parts = t.name.split("::");
    const fn = parts.slice(1).join(".") || parts[0]!;
    const sec = sections.get(fn) ?? sections.get(parts[parts.length - 1]!) ?? sections.get("ERROR collecting " + parts[0]);
    if (sec) t.output = lastLines(sec);
  }

  let buildFailed = false;
  // 5 = no tests collected; anything else non-zero with no results means pytest never got going.
  if (tests.length === 0 && exitCode !== null && exitCode !== 0 && exitCode !== 5) buildFailed = true;
  if (tests.length === 0 && /^(SyntaxError|ImportError|ModuleNotFoundError)/m.test(stderr)) buildFailed = true;
  return finalize(tests, buildFailed);
}
