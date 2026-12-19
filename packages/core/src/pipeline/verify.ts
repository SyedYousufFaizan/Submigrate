// Stage 4: VERIFY — run the original and the migrated code on the same vectors and compare (SPEC §13.4).
import fs from "node:fs";
import { EquivalenceReport, TestSummary, type FeatureIR, type OracleOutput, type OracleResult, type Vector } from "@submigrate/schemas";
import { looksLikePlaceholder, parseFileBlocks, type FileBlock } from "../llm/fileblocks";
import { oracleHealTask, oraclesTask, SOURCE_ORACLE_DIR } from "../llm/prompts";
import { fileBlocksText, mismatchFixTask, type TaskFile } from "../llm/prompts-lower";
import { safeWriteFile, ToolchainRunner } from "../toolchain/runner";
import { summarizeTests } from "../toolchain/attribution";
import type { Run } from "../run";
import { safeJoin } from "../util/paths";
import { redactError } from "../util/redact";
import { tail } from "../util/proc";
import { asCancellation, isCancellation, throwIfCancelled } from "../util/cancel";
import { compareResults } from "./compare";
import { readIR } from "./lift";
import { openSavantSession, type SavantSession } from "./savant-session";

export const VERIFY_ITERATIONS = 50;
export const MAX_FIX_ROUNDS = 2;
/** Each oracle runs this many times, one after the other; results come from the first run, timing is the median. */
export const TIMING_RUNS = 3;
const MAX_MISMATCHES_SHOWN = 10;

export class VerifyError extends Error {
  override name = "VerifyError";
}

export interface VerifyOptions {
  fetch?: typeof fetch;
  /** Test hook. */
  session?: SavantSession;
  looseErrors?: boolean;
  iterations?: number;
  /** Ask Savant for new oracle programs even when they already exist. */
  regenerateOracles?: boolean;
  /**
   * Cancels the stage at the next safe point: between rounds (an in-flight Savant call is aborted, a running oracle or test
   * is killed). A mismatch fix that was not checked yet is put back first. Throws RunCancelledError; the stage is marked failed.
   */
  signal?: AbortSignal;
}

export interface VerifyResult {
  report: EquivalenceReport;
  status: "green" | "partial";
}

interface Mismatch {
  id: string;
  input: Vector;
  source: OracleResult;
  target: OracleResult;
  diff: string[];
}

interface Round {
  source: OracleOutput;
  target: OracleOutput;
  matched: number;
  mismatches: Mismatch[];
}

const normRel = (p: string): string => p.trim().replace(/^(\.\/)+/, "");

export async function verify(run: Run, opts: VerifyOptions = {}): Promise<VerifyResult> {
  await run.setStage("verify", "running");
  try {
    if (run.state.stages.lower.status !== "done") throw new VerifyError("lower has not finished for this run; run \`submigrate lower " + run.id + "\` first");
    const { ir, vectors } = await readIR(run);
    return await verifyWith(run, ir, vectors, opts);
  } catch (e) {
    const message = redactError(e);
    try {
      await run.events.emit({ type: "error", payload: { stage: "verify", message } });
      await run.setStage("verify", "failed", message);
    } catch {
      // keep the original error
    }
    throw e;
  }
}

async function verifyWith(run: Run, ir: FeatureIR, vectors: Vector[], opts: VerifyOptions): Promise<VerifyResult> {
  const ws = run.path("workspace");
  const oracleDir = run.path("oracle");
  const tc = ir.targetToolchain;
  const src = ir.sourceToolchain;
  const iterations = opts.iterations ?? VERIFY_ITERATIONS;
  const say = (message: string, level: "info" | "warn" = "info"): void => {
    void run.events.emit({ type: "log", payload: { level, message } }).catch(() => undefined);
  };
  const signal = opts.signal;
  const cancelled = (): void => throwIfCancelled(signal);
  const runner = new ToolchainRunner(tc, ws, run.cfg.limits, { onCommand: (cmd) => say("$ " + cmd), ...(signal ? { signal } : {}) });
  let session = opts.session;
  const getSession = async (): Promise<SavantSession> => (session ??= await openSavantSession(run, { fetch: opts.fetch, ...(signal ? { signal } : {}) }));

  const srcOracleRel = SOURCE_ORACLE_DIR + src.oracleFile; // "oracle/<file>", relative to the run folder
  const tgtOracleRel = normRel(tc.oracleFile); // relative to the workspace
  const moduleRels = [...new Set(ir.modules.map((m) => normRel(m.targetPath)))];
  const readWs = (rel: string): string | undefined => {
    try {
      return fs.readFileSync(safeJoin(ws, rel), "utf8");
    } catch {
      return undefined;
    }
  };
  const readSrcOracle = (): string | undefined => {
    try {
      return fs.readFileSync(safeJoin(run.dir, srcOracleRel), "utf8");
    } catch {
      return undefined;
    }
  };
  const oracleFiles = (): FileBlock[] => {
    const out: FileBlock[] = [];
    const s = readSrcOracle();
    if (s !== undefined) out.push({ path: srcOracleRel, content: s });
    const t = readWs(tgtOracleRel);
    if (t !== undefined) out.push({ path: tgtOracleRel, content: t });
    return out;
  };
  const moduleFiles = (): TaskFile[] => moduleRels.flatMap((p) => {
    const c = readWs(p);
    return c === undefined ? [] : [{ path: p, content: c }];
  });

  /** Writes oracle FILE blocks: the source oracle into runs/<id>/oracle/ (never the source repo), the target one into the workspace. */
  const applyOracleBlocks = async (text: string): Promise<string[]> => {
    const written: string[] = [];
    for (const f of parseFileBlocks(text).files) {
      const p = normRel(f.path);
      if (looksLikePlaceholder(f.content)) {
        say("ignored oracle FILE block " + p + " (it elides code)", "warn");
        continue;
      }
      if (p === srcOracleRel || p === src.oracleFile) {
        fs.mkdirSync(oracleDir, { recursive: true });
        safeWriteFile(run.dir, srcOracleRel, f.content);
        written.push(srcOracleRel);
      } else if (p === tgtOracleRel) {
        safeWriteFile(ws, tgtOracleRel, f.content);
        written.push(tgtOracleRel);
      } else {
        say("ignored oracle FILE block " + p + " (expected " + srcOracleRel + " or " + tgtOracleRel + ")", "warn");
      }
    }
    if (written.length > 0) await run.events.emit({ type: "files_written", payload: { by: "savant", paths: written } });
    return written;
  };

  const resolveEnv = (env: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = { PYTHONDONTWRITEBYTECODE: "1" }; // never write __pycache__ into the source repo
    for (const [k, v] of Object.entries(env ?? {})) {
      out[k] = v.replaceAll("<sourceDir>", run.state.input.sourceDir).replaceAll("<workspace>", ws).replaceAll("<oracleDir>", oracleDir);
    }
    return out;
  };

  /** Build the target, run both oracles, compare every vector. */
  const runRound = async (): Promise<{ ok: true; round: Round } | { ok: false; failures: { which: "source" | "target"; cmd: string; output: string }[] }> => {
    const failures: { which: "source" | "target"; cmd: string; output: string }[] = [];
    cancelled();
    const build = await runner.build();
    cancelled(); // a killed build or oracle says nothing about the code
    await run.events.emit({
      type: "build_result",
      payload: { phase: "verify", ok: build.ok, durationMs: build.durationMs, errorCount: build.errors.length, outputTail: tail(build.output, 8000) },
    });
    if (!build.ok) return { ok: false, failures: [{ which: "target", cmd: tc.buildCmd, output: build.output }] };
    const input = { iterations, vectors };
    say("running the original (" + src.language + ") and the migrated (" + tc.language + ") oracle on " + vectors.length + " vectors × " + iterations + " iterations");
    // One after the other, never in parallel: two oracles competing for the CPU distort the timing.
    const runSource = () => runner.runOracle(src.oracleCmd, input, { cwd: oracleDir, env: resolveEnv(src.env) });
    const runTarget = () => runner.runOracle(tc.oracleCmd, input, { cwd: ws });
    const s = await runSource();
    cancelled();
    const t = await runTarget();
    cancelled();
    if (!s.output) failures.push({ which: "source", cmd: src.oracleCmd, output: (s.error ?? "") + "\n" + s.stderr + "\n" + s.raw });
    if (!t.output) failures.push({ which: "target", cmd: tc.oracleCmd, output: (t.error ?? "") + "\n" + t.stderr + "\n" + t.raw });
    if (!s.output || !t.output) return { ok: false, failures };
    const sTimes = [s.output.elapsedMs];
    const tTimes = [t.output.elapsedMs];
    for (let k = 1; k < TIMING_RUNS; k++) {
      const s2 = await runSource();
      cancelled();
      const t2 = await runTarget();
      cancelled();
      if (s2.output) sTimes.push(s2.output.elapsedMs);
      if (t2.output) tTimes.push(t2.output.elapsedMs);
    }
    const median = (xs: number[]): number => {
      const v = [...xs].sort((a, b) => a - b);
      return v.length % 2 === 1 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
    };
    s.output.elapsedMs = median(sTimes);
    t.output.elapsedMs = median(tTimes);
    say("timing (" + TIMING_RUNS + " runs each, median): source " + sTimes.map((x) => x.toFixed(1)).join("/") + " ms · target " + tTimes.map((x) => x.toFixed(1)).join("/") + " ms");
    const sById = new Map(s.output.results.map((r) => [r.id, r]));
    const tById = new Map(t.output.results.map((r) => [r.id, r]));
    const mismatches: Mismatch[] = [];
    let matched = 0;
    for (const v of vectors) {
      const sr = sById.get(v.id) ?? { id: v.id, ok: false, errorCategory: "missing", errorMessage: "the source oracle returned no result for this vector" };
      const tr = tById.get(v.id) ?? { id: v.id, ok: false, errorCategory: "missing", errorMessage: "the target oracle returned no result for this vector" };
      const c = compareResults(sr, tr, { ...(opts.looseErrors ? { looseErrors: true } : {}) });
      if (c.equal && sr.errorCategory !== "missing") matched++;
      else mismatches.push({ id: v.id, input: v, source: sr, target: tr, diff: c.diff.length > 0 ? c.diff : ["$: missing result"] });
    }
    return { ok: true, round: { source: s.output, target: t.output, matched, mismatches } };
  };

  const emitResult = async (n: number, r: Round): Promise<void> => {
    const sourceMs = r.source.elapsedMs;
    const targetMs = r.target.elapsedMs;
    await run.events.emit({
      type: "equivalence_result",
      payload: {
        round: n,
        vectors: vectors.length,
        matched: r.matched,
        parityPct: Math.round((r.matched / Math.max(1, vectors.length)) * 1000) / 10,
        sourceMs,
        targetMs,
        speedupX: targetMs > 0 ? Math.round((sourceMs / targetMs) * 100) / 100 : 0,
      },
    });
  };

  const runTests = async (): Promise<TestSummary | undefined> => {
    const t = await runner.test();
    cancelled();
    if (t.buildFailed) return undefined;
    const summary = TestSummary.parse(summarizeTests(t, ir.modules));
    await run.events.emit({ type: "test_progress", payload: { phase: "verify", passed: summary.passed, failed: summary.failed, total: summary.total, byModule: summary.byModule } });
    return summary;
  };

  // ── 1. oracle programs ────────────────────────────────────────
  if (opts.regenerateOracles || !readSrcOracle() || readWs(tgtOracleRel) === undefined) {
    const s = await getSession();
    const task = oraclesTask(ir) + "\n\nCurrent files of the migrated package (the real API to call):\n" + fileBlocksText(moduleFiles());
    const res = await s.call("oracles", task, { effort: "low", maxTokens: 64_000 });
    const written = await applyOracleBlocks(res.text);
    if (!written.includes(srcOracleRel) || !written.includes(tgtOracleRel)) say("Savant did not write both oracle programs (got: " + (written.join(", ") || "none") + ")", "warn");
  } else {
    say("reusing the oracle programs from an earlier verify (use --regenerate-oracles to rewrite them)");
  }

  // ── 2. build + run, with one heal round ──────────────────────
  let first = await runRound();
  if (!first.ok) {
    say("an oracle program failed; asking Savant to fix it (oracle-heal)", "warn");
    const s = await getSession();
    const res = await s.call("oracle-heal", oracleHealTask({ ir, failures: first.failures, currentFiles: oracleFiles() }), { effort: "low", maxTokens: 64_000 });
    await applyOracleBlocks(res.text);
    first = await runRound();
    if (!first.ok) {
      throw new VerifyError("the oracle programs still fail after one heal round:\n" + first.failures.map((f) => f.which + " (" + f.cmd + "): " + tail(f.output, 1500)).join("\n"));
    }
  }
  let best = first.round;
  await emitResult(0, best);
  say("parity " + best.matched + "/" + vectors.length + " · source " + best.source.elapsedMs.toFixed(1) + " ms · target " + best.target.elapsedMs.toFixed(1) + " ms");

  // ── 3. mismatch-fix rounds ────────────────────────────────────
  let fixRounds = 0;
  let baseline = await runTests();
  for (let round = 1; round <= MAX_FIX_ROUNDS && best.mismatches.length > 0; round++) {
    cancelled();
    fixRounds = round;
    const allowed = [...moduleRels, tgtOracleRel, srcOracleRel];
    const files: TaskFile[] = [...moduleFiles(), ...oracleFiles()];
    const shown = best.mismatches.slice(0, MAX_MISMATCHES_SHOWN).map((m) => ({ input: m.input, sourceOutput: m.source, targetOutput: m.target, diff: m.diff }));
    let text: string;
    try {
      const s = await getSession();
      const res = await s.call("mismatch-fix", mismatchFixTask({ mismatches: shown, files, allowedPaths: allowed }), { effort: round === 1 ? "low" : "high", maxTokens: 64_000 });
      text = res.text;
    } catch (e) {
      if (isCancellation(e, signal)) throw asCancellation(e);
      say("mismatch-fix call failed: " + redactError(e), "warn");
      break;
    }
    const snapshot = new Map<string, { root: string; content: string | undefined }>();
    const changed: string[] = [];
    for (const f of parseFileBlocks(text).files) {
      const p = normRel(f.path);
      if (!allowed.includes(p) || looksLikePlaceholder(f.content)) {
        say("mismatch-fix: ignored FILE block " + p + (allowed.includes(p) ? " (it elides code)" : " (not allowed)"), "warn");
        continue;
      }
      const root = p === srcOracleRel ? run.dir : ws;
      if (!snapshot.has(p)) snapshot.set(p, { root, content: p === srcOracleRel ? readSrcOracle() : readWs(p) });
      safeWriteFile(root, p, f.content);
      changed.push(p);
      if (p === srcOracleRel || p === tgtOracleRel) say("mismatch-fix changed an oracle program: " + p + " (Savant judged the oracle wrong)", "warn");
    }
    if (changed.length === 0) {
      say("mismatch-fix round " + round + ": Savant changed no files", "warn");
      continue;
    }
    await run.events.emit({ type: "files_written", payload: { by: "savant", paths: changed } });
    const restore = async (why: string): Promise<void> => {
      say("mismatch-fix round " + round + " reverted: " + why, "warn");
      for (const [p, s] of snapshot) if (s.content !== undefined) safeWriteFile(s.root, p, s.content);
    };
    /** Cancelled while the fix was being checked: never keep an unchecked fix. */
    const checking = async <T>(p: Promise<T>): Promise<T> => {
      try {
        return await p;
      } catch (e) {
        if (isCancellation(e, signal)) for (const [p2, s] of snapshot) if (s.content !== undefined) safeWriteFile(s.root, p2, s.content);
        throw e;
      }
    };
    const tests = await checking(runTests());
    if (!tests) {
      await restore("the tests no longer build");
      continue;
    }
    if (baseline && tests.passed < baseline.passed) {
      await restore("fewer tests pass (" + tests.passed + " < " + baseline.passed + ")");
      continue;
    }
    const again = await checking(runRound());
    if (!again.ok || again.round.matched < best.matched) {
      await restore(!again.ok ? "an oracle stopped working" : "parity went down (" + again.round.matched + " < " + best.matched + ")");
      continue;
    }
    await run.events.emit({
      type: "escalation",
      payload: { reason: "equivalence: " + best.matched + " → " + again.round.matched + " of " + vectors.length + " vectors match", filesChanged: changed, testAmendments: [] },
    });
    best = again.round;
    baseline = tests;
    await emitResult(round, best);
  }

  // ── 4. report ─────────────────────────────────────────────────
  const t = run.state.totals.savant;
  const sourceMs = best.source.elapsedMs;
  const targetMs = best.target.elapsedMs;
  const report = EquivalenceReport.parse({
    runId: run.id,
    pair: ir.sourceLanguage + " → " + ir.targetLanguage,
    vectors: vectors.length,
    matched: best.matched,
    parityPct: Math.round((best.matched / Math.max(1, vectors.length)) * 1000) / 10,
    mismatches: best.mismatches,
    timing: { iterations, sourceMs, targetMs, speedupX: targetMs > 0 ? Math.round((sourceMs / targetMs) * 100) / 100 : 0, method: "in-process" },
    fixRounds,
    savant: structuredClone(t),
    cacheHitPctWarm: t.warmPromptTokens > 0 ? Math.round((t.warmCachedTokens / t.warmPromptTokens) * 1000) / 10 : 0,
    generatedAt: new Date().toISOString(),
  });
  fs.mkdirSync(run.path("reports"), { recursive: true });
  fs.writeFileSync(run.path("reports", "equivalence_report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  await run.updateTotals((tt) => {
    tt.parity = { matched: report.matched, total: report.vectors };
    tt.speedupX = report.timing.speedupX;
  });
  await run.setStage("verify", "done");
  return { report, status: report.matched === report.vectors ? "green" : "partial" };
}

