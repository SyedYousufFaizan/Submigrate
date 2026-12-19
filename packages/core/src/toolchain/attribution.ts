// Test → module attribution (SPEC §11.4).
import type { ModuleSpec, ParsedTestRun, TestSummary } from "@submigrate/schemas";

type Mod = Pick<ModuleSpec, "id" | "testNamePrefix" | "testPath">;

function norm(p: string): string {
  let f = p.trim();
  while (f.startsWith("./")) f = f.slice(2);
  return f;
}

function fileMatches(file: string, testPath: string): boolean {
  const a = norm(file);
  const b = norm(testPath);
  return b !== "" && (a === b || a.endsWith("/" + b));
}

/** Which module owns this test? File part (pytest/vitest "file::name") first, then the longest testNamePrefix. */
export function attributeTest(name: string, modules: Mod[]): string | undefined {
  const sep = name.indexOf("::");
  if (sep > 0) {
    const file = name.slice(0, sep);
    if (/\.\w+$/.test(file)) {
      let best: Mod | undefined;
      for (const m of modules) {
        if (fileMatches(file, m.testPath) && (!best || norm(m.testPath).length > norm(best.testPath).length)) best = m;
      }
      if (best) return best.id;
    }
  }
  const lastSep = name.lastIndexOf("::");
  const leaf = lastSep >= 0 ? name.slice(lastSep + 2) : name;
  let best: Mod | undefined;
  for (const m of modules) {
    const p = m.testNamePrefix;
    if (!p) continue;
    const hit = name.startsWith(p) || leaf.startsWith(p) || leaf.startsWith("test_" + p);
    if (hit && (!best || p.length > best.testNamePrefix.length)) best = m;
  }
  return best?.id;
}

/** Totals plus per-module pass counts. Every module gets a row; "other" appears only when some test matched no module. */
export function summarizeTests(run: ParsedTestRun, modules: Mod[]): TestSummary {
  const byModule: Record<string, { passed: number; total: number }> = {};
  for (const m of modules) byModule[m.id] = { passed: 0, total: 0 };
  for (const t of run.tests) {
    const id = attributeTest(t.name, modules) ?? "other";
    const b = (byModule[id] ??= { passed: 0, total: 0 });
    b.total++;
    if (t.status === "pass") b.passed++;
  }
  return { total: run.total, passed: run.passed, failed: run.failed, byModule };
}
