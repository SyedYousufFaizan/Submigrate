// Original fixtures: run the source project's data-driven test cases (e.g. JSON case files) against the migrated code,
// then let Savant fix the module files until more cases pass. Generic across languages: Savant writes the runner test.
import fs from "node:fs";
import path from "node:path";
import type { FeatureIR, TestSummary } from "@submigrate/schemas";
import { looksLikePlaceholder, parseFileBlocks } from "../llm/fileblocks";
import { FIXTURE_DIR, FIXTURE_REPORT, fixtureFixTask, fixturesTask, type FixtureFailure, type TaskFile } from "../llm/prompts-lower";
import { safeWriteFile, type TestRunResult } from "../toolchain/runner";
import type { Run } from "../run";
import { safeJoin } from "../util/paths";
import { redactError } from "../util/redact";
import { tail } from "../util/proc";
import { asCancellation, isCancellation, throwIfCancelled } from "../util/cancel";
import { BudgetExceededError, type SavantSession } from "./savant-session";

export const FIXTURE_FILES_MAX_BYTES = 20 * 1024 * 1024;
export const FIXTURE_FIX_ROUNDS = 2;
const MODULE_FILES_CHAR_CAP = 250_000;
const FAILURES_SHOWN = 25;
const SETUP_ROUNDS = 2;
const SKIP = new Set([".git", "node_modules", "target", ".venv", "__pycache__", "vendor", ".submigrate", "testdata"]);

export interface FixtureManifest {
  status: "ready" | "none" | "disabled";
  files: string[];
  testPath?: string;
  reason?: string;
  createdAt: string;
}

export interface FixtureCase {
  file: string;
  case: string;
  ok: boolean;
  expected: string;
  got: string;
}

export interface FixtureReport {
  total: number;
  passed: number;
  failed: number;
  byFile: Record<string, { passed: number; total: number }>;
  failing: FixtureCase[];
}

export type CheckOutcome = { ok: true; summary: TestSummary; test: TestRunResult } | { ok: false; output: string };

export interface FixtureDeps {
  run: Run;
  ir: FeatureIR;
  getSession(): Promise<SavantSession>;
  /** Build + run the whole test suite. */
  check(): Promise<CheckOutcome>;
  say(message: string, level?: "info" | "warn"): void;
  guardBudget(): void;
  /** Cancels between rounds (RunCancelledError). Files written in an unfinished round are taken back first. */
  signal?: AbortSignal;
}

/** The single runner test Savant writes is named like TestSubmigrateFixtures / test_submigrate_fixtures. */
export const isFixtureTest = (name: string): boolean => name.toLowerCase().replace(/[^a-z]/g, "").includes("submigratefixtures");

const normRel = (p: string): string => p.trim().replace(/^\\.\//, "").replace(/^(\.\/)+/, "");
const asText = (v: unknown): string => {
  const s = typeof v === "string" ? v : JSON.stringify(v) ?? String(v);
  return s.length > 500 ? s.slice(0, 500) + "…" : s;
};

/** Reads the runner's report; undefined when missing or unreadable. */
export function readFixtureReport(ws: string): FixtureReport | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(ws, FIXTURE_REPORT), "utf8"));
  } catch {
    return undefined;
  }
  const list = raw && typeof raw === "object" ? (raw as { cases?: unknown }).cases : undefined;
  if (!Array.isArray(list)) return undefined;
  const rep: FixtureReport = { total: 0, passed: 0, failed: 0, byFile: {}, failing: [] };
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    const fc: FixtureCase = { file: asText(o.file ?? "?"), case: asText(o.case ?? ""), ok: o.ok === true, expected: asText(o.expected ?? ""), got: asText(o.got ?? "") };
    rep.total++;
    const b = (rep.byFile[fc.file] ??= { passed: 0, total: 0 });
    b.total++;
    if (fc.ok) {
      rep.passed++;
      b.passed++;
    } else {
      rep.failed++;
      rep.failing.push(fc);
    }
  }
  return rep;
}

function clearReport(ws: string): void {
  fs.rmSync(path.join(ws, FIXTURE_REPORT), { force: true });
}

/** Native (non-fixture) tests that pass. */
export function nativePassed(test: TestRunResult): number {
  return test.tests.filter((t) => t.status === "pass" && !isFixtureTest(t.name)).length;
}

function listFiles(root: string, dir = "", out: string[] = []): string[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length > 500) break;
    const rel = dir ? dir + "/" + e.name : e.name;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) listFiles(root, rel, out);
    } else if (e.isFile()) out.push(rel);
  }
  return out;
}

function moduleFiles(ws: string, ir: FeatureIR): { files: TaskFile[]; signatures?: string } {
  const paths = [...new Set([...ir.globalTypes.map((g) => g.targetPath), ...ir.modules.map((m) => m.targetPath)].map(normRel))];
  const files: TaskFile[] = [];
  for (const p of paths) {
    try {
      files.push({ path: p, content: fs.readFileSync(safeJoin(ws, p), "utf8") });
    } catch {
      // missing file: skip
    }
  }
  if (files.reduce((n, f) => n + f.content.length, 0) <= MODULE_FILES_CHAR_CAP) return { files };
  const signatures = ir.modules.map((m) => m.targetPath + ":\n" + m.publicSignatures.map((s) => "  " + s).join("\n")).join("\n");
  return { files: [], signatures };
}

function saveManifest(run: Run, m: FixtureManifest): FixtureManifest {
  fs.mkdirSync(run.path("ir"), { recursive: true });
  fs.writeFileSync(run.path("ir", "fixtures.json"), JSON.stringify(m, null, 2) + "\n", "utf8");
  return m;
}

export function loadFixtureManifest(run: Run): FixtureManifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(run.path("ir", "fixtures.json"), "utf8")) as FixtureManifest;
  } catch {
    return undefined;
  }
}

/** Once per run: Savant lists the original's fixture files and writes the runner test; SubMigrate copies the fixtures in. */
export async function setupFixtures(d: FixtureDeps): Promise<FixtureManifest> {
  const existing = loadFixtureManifest(d.run);
  if (existing) return existing;
  const { run, ir } = d;
  const ws = run.path("workspace");
  const taken = listFiles(ws);
  const takenSet = new Set(taken);
  let prev: TaskFile | undefined;
  let problem: string | undefined;
  let copied: string[] = [];
  let testPath: string | undefined;

  /** Cancelled half-way through setup: take back the runner test and the copied fixtures (no manifest is saved, so the next lower starts setup again). */
  const undoSetup = (): void => {
    if (testPath) fs.rmSync(safeJoin(ws, testPath), { force: true });
    fs.rmSync(path.join(ws, FIXTURE_DIR), { recursive: true, force: true });
    clearReport(ws);
  };

  for (let round = 0; round < SETUP_ROUNDS; round++) {
    if (d.signal?.aborted) {
      undoSetup();
      throwIfCancelled(d.signal);
    }
    d.guardBudget();
    const mods = moduleFiles(ws, ir);
    const task = fixturesTask({
      targetLanguage: run.state.target.language,
      files: mods.files,
      ...(mods.signatures ? { signatures: mods.signatures } : {}),
      takenPaths: taken,
      ...(problem && prev ? { problem, previous: prev } : {}),
    });
    let res;
    try {
      res = await (await d.getSession()).call("fixtures", task, { effort: "low", maxTokens: 64_000 });
    } catch (e) {
      if (isCancellation(e, d.signal)) undoSetup();
      throw e;
    }
    const listed = [...res.text.matchAll(/^\s*FIXTURES:\s*(\S+)\s*$/gm)].map((m) => normRel(m[1]!)).filter((p) => p.toUpperCase() !== "NONE");
    if (listed.length === 0 && round === 0) {
      d.say(/FIXTURES:\s*NONE/.test(res.text) ? "fixtures: the original has no data-driven test fixtures" : "fixtures: Savant listed no fixture files", "info");
      return saveManifest(run, { status: "none", files: [], createdAt: new Date().toISOString() });
    }
    if (round === 0 || copied.length === 0) {
      copied = [];
      let bytes = 0;
      for (const p of listed) {
        try {
          const src = safeJoin(run.state.input.sourceDir, p);
          const st = fs.statSync(src);
          if (!st.isFile()) continue;
          bytes += st.size;
          if (bytes > FIXTURE_FILES_MAX_BYTES) {
            d.say("fixtures: stopped copying at 20 MB", "warn");
            break;
          }
          const dest = safeJoin(ws, FIXTURE_DIR + "/" + p);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          copied.push(p);
        } catch (e) {
          d.say("fixtures: could not copy " + p + ": " + (e instanceof Error ? e.message : String(e)), "warn");
        }
      }
      d.say("fixtures: copied " + copied.length + " original fixture file(s) into " + FIXTURE_DIR + "/");
    }
    const parsed = parseFileBlocks(res.text);
    const block = parsed.files.find((f) => {
      const p = normRel(f.path);
      return (!takenSet.has(p) || p === testPath) && !p.startsWith("testdata/") && !p.startsWith(".submigrate") && !looksLikePlaceholder(f.content);
    });
    if (copied.length === 0 || !block) {
      problem = undefined;
      d.say("fixtures: " + (copied.length === 0 ? "no fixture file could be copied" : "Savant wrote no usable runner test"), "warn");
      break;
    }
    if (testPath && testPath !== normRel(block.path)) fs.rmSync(safeJoin(ws, testPath), { force: true });
    testPath = normRel(block.path);
    safeWriteFile(ws, testPath, block.content);
    await run.events.emit({ type: "files_written", payload: { by: "savant", paths: [testPath] } });
    prev = { path: testPath, content: block.content };
    clearReport(ws);
    let r: CheckOutcome;
    try {
      r = await d.check();
    } catch (e) {
      if (isCancellation(e, d.signal)) undoSetup();
      throw e;
    }
    const rep = r.ok ? readFixtureReport(ws) : undefined;
    if (r.ok && rep && rep.total > 0) {
      d.say("fixtures: runner test " + testPath + " checks " + rep.total + " original cases");
      return saveManifest(run, { status: "ready", files: copied, testPath, createdAt: new Date().toISOString() });
    }
    problem = r.ok
      ? "The test ran but " + FIXTURE_REPORT + " was missing, unreadable or empty. Test output:\n" + tail(r.test.tests.find((t) => isFixtureTest(t.name))?.output ?? r.test.output, 20_000)
      : r.output;
    d.say("fixtures: the runner test " + (r.ok ? "wrote no usable report" : "does not build") + (round + 1 < SETUP_ROUNDS ? "; asking Savant to fix it" : ""), "warn");
  }

  // Give up cleanly: the project must keep compiling.
  if (testPath) fs.rmSync(safeJoin(ws, testPath), { force: true });
  fs.rmSync(path.join(ws, FIXTURE_DIR), { recursive: true, force: true });
  clearReport(ws);
  return saveManifest(run, { status: "disabled", files: copied, reason: "the fixture runner test could not be made to work", createdAt: new Date().toISOString() });
}

/** Fix rounds: failing fixture cases go to Savant with every module file; a fix is kept only when it helps and breaks nothing. */
export async function polishFixtures(d: FixtureDeps, m: FixtureManifest): Promise<FixtureReport | undefined> {
  const { run, ir } = d;
  const ws = run.path("workspace");
  clearReport(ws);
  let r = await d.check();
  let rep = r.ok ? readFixtureReport(ws) : undefined;
  if (!r.ok || !rep) {
    d.say("fixtures: could not run the fixture test (" + (r.ok ? "no report" : "build failed") + ")", "warn");
    return undefined;
  }
  d.say("fixtures: " + rep.passed + "/" + rep.total + " original cases pass");
  const allowed = [...new Set(ir.modules.map((x) => normRel(x.targetPath)))];

  for (let round = 0; round < FIXTURE_FIX_ROUNDS && rep.failed > 0 && r.ok; round++) {
    throwIfCancelled(d.signal);
    d.guardBudget();
    const failures: FixtureFailure[] = rep.failing.slice(0, FAILURES_SHOWN).map((c) => ({ file: c.file, case: c.case, expected: c.expected, got: c.got }));
    const mods = moduleFiles(ws, ir);
    const files = mods.files.length > 0 ? mods.files : allowed.flatMap((p) => {
      try {
        return [{ path: p, content: fs.readFileSync(safeJoin(ws, p), "utf8") }];
      } catch {
        return [];
      }
    });
    const effort = round === 0 ? "low" : "high";
    let text: string;
    try {
      const res = await (await d.getSession()).call(
        "fixture-fix",
        fixtureFixTask({ failures, failingCount: rep.failed, totalCount: rep.total, files, allowedPaths: allowed, testPath: m.testPath ?? "?" }),
        { effort, maxTokens: 64_000 },
      );
      text = res.text;
    } catch (e) {
      if (e instanceof BudgetExceededError) throw e;
      if (isCancellation(e, d.signal)) throw asCancellation(e);
      d.say("fixtures: fix call failed: " + redactError(e), "warn");
      break;
    }
    const parsed = parseFileBlocks(text);
    const snapshot = new Map<string, string>();
    const changed: string[] = [];
    for (const f of parsed.files) {
      const p = normRel(f.path);
      if (!allowed.includes(p)) {
        d.say("fixtures: ignored FILE block " + p + " (only module files may change)", "warn");
        continue;
      }
      if (looksLikePlaceholder(f.content)) {
        d.say("fixtures: ignored FILE block " + p + " (it elides code)", "warn");
        continue;
      }
      try {
        if (!snapshot.has(p)) snapshot.set(p, fs.readFileSync(safeJoin(ws, p), "utf8"));
        safeWriteFile(ws, p, f.content);
        changed.push(p);
      } catch (e) {
        d.say("fixtures: could not write " + p + ": " + (e instanceof Error ? e.message : String(e)), "warn");
      }
    }
    if (changed.length === 0) {
      d.say("fixtures: Savant returned no file changes (round " + (round + 1) + ")", "warn");
      continue;
    }
    await run.events.emit({ type: "files_written", payload: { by: "savant", paths: changed } });
    const before = { native: nativePassed(r.test), fx: rep.passed };
    clearReport(ws);
    let r2: CheckOutcome;
    try {
      r2 = await d.check();
    } catch (e) {
      if (isCancellation(e, d.signal)) {
        // cancelled before the fix was checked: never keep an unchecked fix
        for (const [p, content] of snapshot) safeWriteFile(ws, p, content);
        clearReport(ws);
      }
      throw e;
    }
    const rep2 = r2.ok ? readFixtureReport(ws) : undefined;
    if (r2.ok && rep2 && nativePassed(r2.test) >= before.native && rep2.passed > before.fx) {
      await run.events.emit({
        type: "escalation",
        payload: { reason: "original fixture cases: " + before.fx + " → " + rep2.passed + " of " + rep2.total + " pass", filesChanged: changed, testAmendments: [] },
      });
      d.say("fixtures: kept Savant's fix — " + rep2.passed + "/" + rep2.total + " original cases pass");
      r = r2;
      rep = rep2;
      continue;
    }
    const why = !r2.ok ? "the build broke" : !rep2 ? "the fixture test wrote no report" : nativePassed(r2.test) < before.native ? "fewer unit tests passed" : "no more fixture cases passed";
    d.say("fixtures: reverted Savant's fix (" + why + ")", "warn");
    for (const [p, content] of snapshot) safeWriteFile(ws, p, content);
    clearReport(ws);
    r = await d.check();
    rep = (r.ok ? readFixtureReport(ws) : undefined) ?? rep;
  }

  fs.mkdirSync(run.path("reports"), { recursive: true });
  fs.writeFileSync(run.path("reports", "fixtures.json"), JSON.stringify({ ...rep, failing: rep.failing.slice(0, 200), files: m.files }, null, 2) + "\n", "utf8");
  const final = rep;
  await run.updateTotals((t) => {
    t.fixtures = { passed: final.passed, total: final.total };
  });
  return rep;
}

/** Setup (once) + fix rounds. Never throws except for the budget stop. */
export async function runFixtures(d: FixtureDeps): Promise<FixtureReport | undefined> {
  try {
    const m = await setupFixtures(d);
    if (m.status !== "ready") return undefined;
    return await polishFixtures(d, m);
  } catch (e) {
    if (e instanceof BudgetExceededError) throw e;
    if (isCancellation(e, d.signal)) throw asCancellation(e);
    d.say("fixtures: skipped after an error: " + redactError(e), "warn");
    return undefined;
  }
}
