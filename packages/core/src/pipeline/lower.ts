// Stage 3: LOWER — workers implement every module, wave by wave, with build + test after each wave (SPEC §13.3).
import fs from "node:fs";
import { TestSummary, type FeatureIR, type ModuleSpec, type ModuleStatus } from "@submigrate/schemas";
import { looksLikePlaceholder, parseFileBlocks } from "../llm/fileblocks";
import { directWorkerTask, escalationTask, tailText, workerSystem, type TaskFile } from "../llm/prompts-lower";
import { redactError } from "../util/redact";
import { tail } from "../util/proc";
import { asCancellation, isCancellation, RunCancelledError, throwIfCancelled } from "../util/cancel";
import { safeWriteFile, ToolchainRunner, type TestRunResult } from "../toolchain/runner";
import { groupErrorsByModule, parseCompileErrors, type CompileError } from "../toolchain/errors";
import { attributeTest, summarizeTests } from "../toolchain/attribution";
import { createWorker } from "../providers/workers/index";
import type { ToolHandler, WorkerClient, WorkerConversation } from "../providers/workers/types";
import { appendTranscript, createWorkerToolbox } from "../providers/workers/tools";
import type { Run } from "../run";
import { safeJoin } from "../util/paths";
import { computeWaves, waveOf } from "./dag";
import { readIR } from "./lift";
import { BudgetExceededError, openSavantSession, type SavantSession } from "./savant-session";
import { loadWorkOrder } from "./workorder";
import { runFixtures } from "./fixtures";

export const MAX_WORKER_TURNS = 16;
/** Worker attempts per module per wave: the first try plus one fix turn (SPEC §13.3). */
export const MAX_WORKER_ATTEMPTS = 2;
export const MAX_ESCALATIONS = 1;
/** Failure output sent back to a worker is cut to about this many tokens. */
export const FIX_OUTPUT_TOKENS = 8_000;
/** Safety net: build/fix rounds per wave. Budgets above end the loop well before this. */
const MAX_ROUNDS = 6;
const ESCALATION_MAX_TOKENS = 64_000;
const DIRECT_MAX_TOKENS = 64_000;

export class LowerError extends Error {
  override name = "LowerError";
}

export interface LowerOptions {
  fetch?: typeof fetch;
  /** Test hook: Savant session (oracle + escalation). */
  session?: SavantSession;
  /** Test hook: the coder worker. */
  worker?: WorkerClient;
  /** Parallel workers per wave. Default cfg.workerConcurrency. */
  concurrency?: number;
  /** Run the original project's data-driven fixtures after the waves (default true). */
  fixtures?: boolean;
  /**
   * Cancels the stage at the next safe point: between waves, build/fix rounds and module attempts (an in-flight model call
   * is aborted, a running build or test is killed). Throws RunCancelledError; the stage is marked failed so `resume` runs it again.
   */
  signal?: AbortSignal;
}

export interface LowerResult {
  summary: TestSummary;
  /** green = every test passes; partial = some fail, or the run stopped early. */
  status: "green" | "partial";
  /** Why the stage stopped before the last wave (budget). */
  stoppedReason?: string;
}

interface ModCtx {
  mod: ModuleSpec;
  wave: number;
  attempts: number;
  escalations: number;
  conv?: WorkerConversation;
  reverted: boolean;
  /** No fixes left for failing tests in this wave. */
  exhausted: boolean;
}

type CheckResult =
  | { ok: true; summary: TestSummary; test: TestRunResult }
  | { ok: false; errors: CompileError[]; output: string };

const normRel = (p: string): string => p.trim().replace(/^(\.\/)+/, "");

/** Every test of the module passes (a module with no attributed tests counts as passing). */
export function moduleTestsOk(summary: TestSummary, id: string): boolean {
  const b = summary.byModule[id];
  return !b || b.total === 0 || b.passed === b.total;
}

async function pool<T>(items: readonly T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const errors: unknown[] = [];
  const lanes = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length) {
      const item = items[i++]!;
      try {
        await fn(item);
      } catch (e) {
        errors.push(e);
      }
    }
  });
  await Promise.all(lanes);
  if (errors.length > 0) throw errors.find((e) => e instanceof RunCancelledError) ?? errors.find((e) => e instanceof BudgetExceededError) ?? errors[0];
}

/** Errors as short "file:line: message" lines. */
function errorLines(errors: readonly CompileError[], max = 60): string {
  return errors
    .slice(0, max)
    .map((e) => e.file + ":" + e.line + (e.col ? ":" + e.col : "") + ": " + e.message)
    .join("\n");
}

/** SPEC §13.3. Returns the final test summary. Throws LowerError when the project can no longer be made to compile. */
export async function lower(run: Run, opts: LowerOptions = {}): Promise<LowerResult> {
  await run.setStage("lower", "running");
  try {
    if (run.state.stages.red.status !== "done") throw new LowerError("red has not finished for this run; run \`submigrate red " + run.id + "\` first");
    const { ir } = await readIR(run);
    return await lowerWith(run, ir, opts);
  } catch (e) {
    const message = redactError(e);
    try {
      await run.events.emit({ type: "error", payload: { stage: "lower", message } });
      await run.setStage("lower", "failed", message);
    } catch {
      // keep the original error
    }
    throw e;
  }
}

async function lowerWith(run: Run, ir: FeatureIR, opts: LowerOptions): Promise<LowerResult> {
  const ws = run.path("workspace");
  const tc = ir.targetToolchain;
  const conc = opts.concurrency ?? run.cfg.workerConcurrency;
  const say = (message: string, level: "info" | "warn" = "info"): void => {
    void run.events.emit({ type: "log", payload: { level, message } }).catch(() => undefined);
  };
  const signal = opts.signal;
  const cancelled = (): void => throwIfCancelled(signal);
  /** A worker or Savant error that is really the cancellation: rethrow it as RunCancelledError. */
  const rethrowCancel = (e: unknown): void => {
    if (isCancellation(e, signal)) throw asCancellation(e);
  };
  const runner = new ToolchainRunner(tc, ws, run.cfg.limits, { onCommand: (cmd) => say("$ " + cmd + "   (in workspace/)"), ...(signal ? { signal } : {}) });
  const modById = new Map(ir.modules.map((m) => [m.id, m]));
  const waves = computeWaves(ir.modules);
  const waveNo = waveOf(waves);
  const tracked = [...new Set(ir.modules.flatMap((m) => [normRel(m.targetPath), normRel(m.testPath)]))];

  const readWs = (rel: string): string | undefined => {
    try {
      return fs.readFileSync(safeJoin(ws, rel), "utf8");
    } catch {
      return undefined;
    }
  };
  const readStub = (rel: string): string | undefined => {
    try {
      return fs.readFileSync(safeJoin(run.path("stubs"), rel), "utf8");
    } catch {
      return undefined;
    }
  };
  const writeWs = (rel: string, content: string): void => void safeWriteFile(ws, rel, content);
  const snapshot = (): Map<string, string | undefined> => new Map(tracked.map((p) => [p, readWs(p)]));
  const restore = (snap: Map<string, string | undefined>, only?: readonly string[]): void => {
    for (const [p, content] of snap) {
      if (only && !only.includes(p)) continue;
      if (content !== undefined && readWs(p) !== content) writeWs(p, content);
    }
  };

  let session: SavantSession | undefined = opts.session;
  const getSession = async (): Promise<SavantSession> => (session ??= await openSavantSession(run, { fetch: opts.fetch, ...(signal ? { signal } : {}) }));
  // The "savant" worker is one warm Savant call per attempt (the archive already holds the whole repo): no tool loop.
  const direct = !opts.worker && run.cfg.worker.kind === "savant";
  const worker = direct ? undefined : (opts.worker ?? createWorker(run.cfg, opts.fetch ? { fetch: opts.fetch } : {}));
  if (direct) say("worker: savant — one warm Savant call per module attempt");
  const system = workerSystem(run.state.sourceLanguage, run.state.target.language);

  const guardBudget = (): void => {
    const t = run.state.totals;
    const spent = t.savant.costUsd + (t.workers.costUsd ?? 0);
    if (spent >= run.cfg.limits.maxRunUsd) {
      throw new BudgetExceededError("run spend $" + spent.toFixed(2) + " reached the limit of $" + run.cfg.limits.maxRunUsd + " (SUBMIGRATE_MAX_RUN_USD)");
    }
  };

  // ── build + test ──────────────────────────────────────────────
  let lastGood = snapshot();
  let lastSummary: TestSummary | undefined;
  const check = async (phase: "wave" | "heal" | "final", wave?: number): Promise<CheckResult> => {
    const w = wave !== undefined ? { wave } : {};
    const build = await runner.build();
    cancelled(); // a cancelled build was killed: its result means nothing
    await run.events.emit({
      type: "build_result",
      payload: { phase, ...w, ok: build.ok, durationMs: build.durationMs, errorCount: build.errors.length, outputTail: tail(build.output, 8000) },
    });
    if (!build.ok) return { ok: false, errors: build.errors, output: build.output };
    const test = await runner.test();
    cancelled();
    if (test.buildFailed) {
      const errors = parseCompileErrors(tc.language, test.output);
      await run.events.emit({
        type: "build_result",
        payload: { phase, ...w, ok: false, durationMs: test.durationMs, errorCount: errors.length, outputTail: tail(test.output, 8000) },
      });
      return { ok: false, errors, output: test.output };
    }
    const summary = TestSummary.parse(summarizeTests(test, ir.modules));
    await run.events.emit({
      type: "test_progress",
      payload: { phase, ...w, passed: summary.passed, failed: summary.failed, total: summary.total, byModule: summary.byModule },
    });
    lastGood = snapshot();
    lastSummary = summary;
    return { ok: true, summary, test };
  };

  // ── module bookkeeping ────────────────────────────────────────
  const setStatus = async (c: ModCtx, status: ModuleStatus, note?: string): Promise<void> => {
    await run.events.emit({
      type: "module_status",
      payload: { moduleId: c.mod.id, status, attempt: c.attempts, ...(note ? { note: note.slice(0, 300) } : {}) },
    });
    await run.setModule(c.mod.id, { status, wave: c.wave, attempts: c.attempts, escalations: c.escalations });
  };

  const addWorkerTotals = (turns: number, usage: { input: number; output: number }, costUsd: number | null): Promise<void> =>
    run.updateTotals((t) => {
      t.workers.calls += turns;
      t.workers.inputTokens += usage.input;
      t.workers.outputTokens += usage.output;
      t.workers.costUsd = t.workers.costUsd === null || costUsd === null ? null : t.workers.costUsd + costUsd;
    });

  // ── savant worker: one warm call returns the whole module file ─
  const directTurn = async (c: ModCtx, status: "coding" | "healing", problem?: string): Promise<void> => {
    cancelled();
    guardBudget();
    c.attempts++;
    await setStatus(c, status);
    const target = normRel(c.mod.targetPath);
    try {
      const wo = await loadWorkOrder(run, ir, c.mod.id, c.wave + 1);
      const task = directWorkerTask({ workOrder: wo.text, targetPath: target, ...(problem ? { problem } : {}) });
      await appendTranscript(run, c.mod.id, { kind: "turn", wave: c.wave, attempt: c.attempts, status, text: task.slice(0, 2000) });
      const s = await getSession();
      const res = await s.call("worker", task, { effort: "low", maxTokens: DIRECT_MAX_TOKENS });
      await appendTranscript(run, c.mod.id, { kind: "savant", n: res.record.n, text: res.text.slice(0, 40_000) });
      const parsed = parseFileBlocks(res.text);
      const mine = parsed.files.filter((f) => normRel(f.path) === target);
      for (const f of parsed.files) if (normRel(f.path) !== target) say(c.mod.id + ": ignored FILE block " + f.path + " (only " + target + " may be written)", "warn");
      let last: { content: string } | undefined = mine[mine.length - 1];
      if (!last && parsed.files.length === 0) {
        // Low effort sometimes answers with a plain code fence instead of FILE markers: accept the single largest fence.
        const fenced = largestFence(res.text);
        if (fenced) {
          say(c.mod.id + ": no FILE markers in Savant's answer; using its code block as " + target);
          last = { content: fenced };
        }
      }
      if (!last || last.content.trim() === "") {
        say(c.mod.id + ": Savant returned no FILE block for " + target, "warn");
      } else if (looksLikePlaceholder(last.content)) {
        say(c.mod.id + ": Savant's file elides code (\"... as above\"); not written", "warn");
      } else {
        writeWs(target, last.content.endsWith("\n") ? last.content : last.content + "\n");
        await run.events.emit({ type: "files_written", payload: { by: "worker", moduleId: c.mod.id, paths: [target] } });
      }
      const done = /^DONE:.*$/m.exec(res.text)?.[0]?.trim();
      if (done) await run.events.emit({ type: "worker_note", payload: { moduleId: c.mod.id, text: done.slice(0, 300) } });
    } catch (e) {
      if (e instanceof BudgetExceededError) throw e;
      rethrowCancel(e);
      say(c.mod.id + ": savant worker attempt " + c.attempts + " failed: " + redactError(e), "warn");
    }
  };

  // ── one worker turn (first try or fix) ────────────────────────
  const workerTurn = async (c: ModCtx, text: string, status: "coding" | "healing"): Promise<void> => {
    if (!worker) throw new Error("no tool-loop worker configured");
    cancelled();
    guardBudget();
    c.attempts++;
    await setStatus(c, status);
    const s = await getSession();
    const toolbox = createWorkerToolbox({
      run,
      moduleId: c.mod.id,
      allowedWritePaths: [c.mod.targetPath],
      workerId: c.mod.id + "#w" + c.wave + "a" + c.attempts,
      savant: s,
    });
    c.conv ??= worker.startConversation(system, toolbox.tools);
    await toolbox.note({ kind: "turn", wave: c.wave, attempt: c.attempts, status, text: text.slice(0, 2000) });
    const onTool: ToolHandler = async (name, input) => {
      const isOracle = name === "query_global_oracle";
      if (isOracle) await setStatus(c, "oracle");
      else if (name === "read_file" || name === "list_files") {
        // a heartbeat: worker turns can take minutes, so show what each worker is looking at
        const arg = input && typeof input === "object" ? ((input as { path?: unknown; dir?: unknown }).path ?? (input as { dir?: unknown }).dir) : undefined;
        say(c.mod.id + " · " + (name === "read_file" ? "reads " : "lists ") + (typeof arg === "string" ? arg : "?"));
      }
      try {
        return await toolbox.onTool(name, input);
      } finally {
        if (isOracle) await setStatus(c, status);
      }
    };
    try {
      const res = await worker.send(c.conv, text, { maxTurns: MAX_WORKER_TURNS, onTool, onMessage: toolbox.onMessage, ...(signal ? { signal } : {}) });
      await addWorkerTotals(res.turns, res.usage, res.costUsd);
      const note = res.finalText.trim().replace(/\s+/g, " ");
      if (note) await run.events.emit({ type: "worker_note", payload: { moduleId: c.mod.id, text: note.slice(0, 300) } });
      if (toolbox.written().length === 0) say(c.mod.id + ": the worker wrote no file this turn (stop: " + res.stopReason + ")", "warn");
    } catch (e) {
      if (e instanceof BudgetExceededError) throw e;
      rethrowCancel(e);
      say(c.mod.id + ": worker attempt " + c.attempts + " failed: " + redactError(e), "warn");
    } finally {
      await toolbox.flush();
    }
  };

  // ── Savant escalation ─────────────────────────────────────────
  const escalate = async (c: ModCtx, failureOutput: string, reason: string): Promise<void> => {
    cancelled();
    guardBudget();
    c.escalations++;
    await setStatus(c, "escalated", reason);
    const deps = c.mod.dependsOn.map((id) => modById.get(id)).filter((m): m is ModuleSpec => m !== undefined);
    const allowed = [c.mod.targetPath, ...deps.map((d) => d.targetPath)].map(normRel);
    const testPath = normRel(c.mod.testPath);
    const names = [...new Set([c.mod.targetPath, c.mod.testPath, ...ir.globalTypes.map((g) => g.targetPath), ...deps.map((d) => d.targetPath)].map(normRel))];
    const files: TaskFile[] = [];
    for (const p of names) {
      const content = readWs(p);
      if (content !== undefined) files.push({ path: p, content });
    }
    let text: string;
    try {
      const s = await getSession();
      const res = await s.call(
        "escalation",
        escalationTask({ moduleId: c.mod.id, failureOutput, moduleSpec: c.mod, files, allowedPaths: allowed, testPath }),
        { effort: "high", maxTokens: ESCALATION_MAX_TOKENS },
      );
      text = res.text;
    } catch (e) {
      if (e instanceof BudgetExceededError) throw e;
      rethrowCancel(e);
      say(c.mod.id + ": escalation failed: " + redactError(e), "warn");
      return;
    }
    const amendments = [...text.matchAll(/^TEST_AMENDMENT:\s*(\S+?):\s*(.+)$/gm)].map((m) => ({ file: normRel(m[1]!), reason: m[2]!.trim() }));
    const testAmendOk = amendments.some((a) => a.file === testPath);
    const parsed = parseFileBlocks(text);
    for (const w of parsed.warnings) say(c.mod.id + " escalation: " + w, "warn");
    const changed: string[] = [];
    for (const f of parsed.files) {
      const p = normRel(f.path);
      if (!allowed.includes(p) && !(p === testPath && testAmendOk)) {
        say(c.mod.id + " escalation: ignored FILE block " + p + " (not allowed for this module)", "warn");
        continue;
      }
      if (looksLikePlaceholder(f.content)) {
        say(c.mod.id + " escalation: ignored FILE block " + p + " (it elides code instead of giving the whole file)", "warn");
        continue;
      }
      try {
        writeWs(p, f.content);
        changed.push(p);
      } catch (e) {
        say(c.mod.id + " escalation: could not write " + p + ": " + (e instanceof Error ? e.message : String(e)), "warn");
      }
    }
    if (changed.length > 0) await run.events.emit({ type: "files_written", payload: { by: "savant", moduleId: c.mod.id, paths: changed } });
    await run.events.emit({
      type: "escalation",
      payload: { moduleId: c.mod.id, reason, filesChanged: changed, testAmendments: amendments.filter((a) => changed.includes(a.file)) },
    });
  };

  /** The next fix for a failing module: a worker fix turn, then one escalation. False when none is left. */
  const remedy = async (c: ModCtx, kind: "build" | "test", detail: string): Promise<boolean> => {
    if (c.attempts < MAX_WORKER_ATTEMPTS) {
      const msg =
        kind === "build"
          ? "The build failed after your change. Fix " + c.mod.targetPath + " (write the whole file with write_file), then reply DONE:.\n\n" + detail
          : "The project builds, but tests for your module fail. Fix " + c.mod.targetPath +
            " (write the whole file with write_file), then reply DONE:. Tests are read-only; if a test looks wrong, ask the oracle and say so in your final message.\n\n" + detail;
      if (direct) await directTurn(c, "healing", (kind === "build" ? "The build failed.\n" : "The project builds, but tests for this module fail.\n") + detail);
      else await workerTurn(c, msg, "healing");
      return true;
    }
    if (c.escalations < MAX_ESCALATIONS) {
      await escalate(c, detail, kind === "build" ? "still does not compile after " + MAX_WORKER_ATTEMPTS + " worker attempts" : "tests still fail after " + MAX_WORKER_ATTEMPTS + " worker attempts");
      return true;
    }
    return false;
  };

  /** Out of fixes and the build is broken: go back to the module's best version that compiled, else the stub. */
  const revertToStub = async (c: ModCtx, bestVersion?: { passed: number; content: string | undefined }): Promise<void> => {
    if (bestVersion && bestVersion.passed > 0 && bestVersion.content !== undefined && !isStub(c.mod)) {
      writeWs(normRel(c.mod.targetPath), bestVersion.content);
      c.reverted = true;
      await setStatus(c, "failed", "kept its best version that compiled (" + bestVersion.passed + " tests passing)");
      return;
    }
    const stub = readStub(c.mod.targetPath);
    if (stub === undefined) say(c.mod.id + ": no stub saved for " + c.mod.targetPath + "; keeping the last version that compiled", "warn");
    else writeWs(normRel(c.mod.targetPath), stub);
    if (stub === undefined) restore(lastGood, [normRel(c.mod.targetPath)]);
    c.reverted = true;
    await setStatus(c, "reverted", "put back the stub so the project keeps compiling");
  };

  const failureText = (t: TestRunResult, summary: TestSummary, mod: ModuleSpec): string => {
    const mine = t.tests.filter((x) => x.status === "fail" && attributeTest(x.name, ir.modules) === mod.id);
    const b = summary.byModule[mod.id];
    const body = mine.map((x) => "--- FAIL: " + x.name + "\n" + (x.output ?? "").trim()).join("\n\n");
    return (b ? b.total - b.passed : mine.length) + " of " + (b?.total ?? "?") + " tests fail (test file: " + mod.testPath + "):\n" + tailText(body || tail(t.output, 30_000), FIX_OUTPUT_TOKENS);
  };

  const buildFailureText = (errors: readonly CompileError[], output: string): string =>
    "Compile errors:\n" + errorLines(errors) + "\n\nBuild output (end):\n" + tailText(output, FIX_OUTPUT_TOKENS);

  const isStub = (m: ModuleSpec): boolean => {
    const stub = readStub(m.targetPath);
    return stub !== undefined && readWs(m.targetPath) === stub;
  };

  // ── start: the workspace must compile ─────────────────────────
  let start = await check("heal");
  if (!start.ok) {
    say("the workspace does not compile; putting back the stubs of modules that are not green", "warn");
    for (const m of ir.modules) {
      if (run.state.modules[m.id]?.status === "green") continue;
      const stub = readStub(m.targetPath);
      if (stub !== undefined) writeWs(normRel(m.targetPath), stub);
    }
    start = await check("heal");
    if (!start.ok) throw new LowerError("the workspace does not compile, even with stubs; run \`submigrate red " + run.id + " --force\`:\n" + tail(start.output, 3000));
  }

  // ── waves ─────────────────────────────────────────────────────
  let stoppedReason: string | undefined;
  try {
    for (const waveIds of waves) {
      cancelled();
      const waveIdx = waveNo[waveIds[0]!] ?? 0;
      const wave = waveIdx + 1; // shown to humans 1-based; run.json keeps the 0-based index from lift
      const todo = waveIds.filter((id) => {
        const m = modById.get(id)!;
        return !(run.state.modules[id]?.status === "green" && !isStub(m) && lastSummary && moduleTestsOk(lastSummary, id));
      });
      if (todo.length === 0) {
        say("wave " + wave + ": every module is already green, skipping");
        continue;
      }
      if (todo.length < waveIds.length) say("wave " + wave + ": skipping green modules " + waveIds.filter((id) => !todo.includes(id)).join(", "));
      await run.events.emit({ type: "wave_started", payload: { wave, modules: todo } });
      const ctxs: ModCtx[] = todo.map((id) => ({ mod: modById.get(id)!, wave: waveIdx, attempts: 0, escalations: 0, reverted: false, exhausted: false }));
      const ctxById = new Map(ctxs.map((c) => [c.mod.id, c]));
      const best = new Map<string, { passed: number; content: string | undefined }>();

      await pool(ctxs, conc, async (c) => {
        if (direct) return directTurn(c, "coding");
        const wo = await loadWorkOrder(run, ir, c.mod.id, wave);
        await workerTurn(c, wo.text, "coding");
      });

      for (let round = 0; ; round++) {
        cancelled();
        const r = await check("wave", wave);
        if (!r.ok) {
          const groups = groupErrorsByModule(r.errors, ir.modules);
          const named = Object.keys(groups).filter((k) => k !== "other");
          // Files of modules outside this wave (an escalation may touch dependencies): back to their last version that compiled.
          const outside = named.filter((id) => !ctxById.has(id));
          for (const id of outside) {
            const m = modById.get(id)!;
            say("wave " + wave + ": " + id + " no longer compiles; restoring its last good version", "warn");
            restore(lastGood, [normRel(m.targetPath), normRel(m.testPath)]);
          }
          let culprits = named.map((id) => ctxById.get(id)).filter((c): c is ModCtx => c !== undefined && !c.reverted);
          if (culprits.length === 0 && outside.length === 0) culprits = ctxs.filter((c) => !c.reverted);
          if (culprits.length === 0 && outside.length === 0) {
            restore(lastGood);
            const again = await check("heal", wave);
            if (!again.ok) throw new LowerError("wave " + wave + ": the project does not compile even after reverting this wave:\n" + tail(again.output, 3000));
            break;
          }
          if (round >= MAX_ROUNDS) {
            for (const c of culprits) await revertToStub(c, best.get(c.mod.id));
            continue;
          }
          await pool(culprits, conc, async (c) => {
            const mine = groups[c.mod.id] ?? r.errors;
            if (!(await remedy(c, "build", buildFailureText(mine, r.output)))) await revertToStub(c, best.get(c.mod.id));
          });
          continue;
        }

        // Builds. Remember each module's best version; find modules with failing tests.
        for (const c of ctxs) {
          const passed = r.summary.byModule[c.mod.id]?.passed ?? 0;
          const prev = best.get(c.mod.id);
          if (!prev || passed > prev.passed) best.set(c.mod.id, { passed, content: readWs(c.mod.targetPath) });
        }
        const failing = ctxs.filter((c) => !c.reverted && !c.exhausted && !moduleTestsOk(r.summary, c.mod.id));
        if (failing.length === 0 || round >= MAX_ROUNDS) break;
        let applied = 0;
        await pool(failing, conc, async (c) => {
          if (await remedy(c, "test", failureText(r.test, r.summary, c.mod))) applied++;
          else c.exhausted = true;
        });
        if (applied === 0) break;
      }

      // A fix must never leave a module worse than its best version in this wave.
      const before = snapshot();
      const regressed = ctxs.filter((c) => {
        const b = best.get(c.mod.id);
        const now = lastSummary?.byModule[c.mod.id]?.passed ?? 0;
        return !c.reverted && b !== undefined && b.content !== undefined && now < b.passed;
      });
      if (regressed.length > 0) {
        for (const c of regressed) {
          say(c.mod.id + ": the last fix made fewer tests pass; restoring the best version (" + best.get(c.mod.id)!.passed + " passing)", "warn");
          writeWs(normRel(c.mod.targetPath), best.get(c.mod.id)!.content!);
        }
        const r = await check("heal", wave);
        if (!r.ok) {
          restore(before);
          const back = await check("heal", wave);
          if (!back.ok) throw new LowerError("wave " + wave + ": could not get back to a compiling state:\n" + tail(back.output, 3000));
        }
      }

      // checkpoint: module statuses + totals
      const summary = lastSummary!;
      for (const c of ctxs) {
        if (c.reverted) continue;
        await setStatus(c, moduleTestsOk(summary, c.mod.id) ? "green" : "failed");
      }
      await updateEarlier(run, ir, summary, waveIds);
      await run.updateTotals((t) => {
        t.tests = { passed: summary.passed, failed: summary.failed, total: summary.total };
      });
    }
    // ── the original's data-driven test fixtures ─────────────────
    if (opts.fixtures !== false) {
      await runFixtures({ run, ir, getSession, check: () => check("heal"), say, guardBudget, ...(signal ? { signal } : {}) });
    }
  } catch (e) {
    if (!(e instanceof BudgetExceededError)) throw e;
    stoppedReason = e.message;
    say("stopping early: " + e.message, "warn");
  }

  // ── final build + test ────────────────────────────────────────
  let final = await check("final");
  if (!final.ok) {
    say("final build failed; putting back the stubs of modules that are not green", "warn");
    for (const m of ir.modules) {
      if (run.state.modules[m.id]?.status === "green") continue;
      const stub = readStub(m.targetPath);
      if (stub !== undefined) writeWs(normRel(m.targetPath), stub);
    }
    final = await check("final");
    if (!final.ok) throw new LowerError("the final build failed:\n" + tail(final.output, 3000));
  }
  const summary = final.summary;
  await updateEarlier(run, ir, summary, []);
  await fs.promises.mkdir(run.path("reports"), { recursive: true });
  await fs.promises.writeFile(run.path("reports", "tests-final.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  await run.updateTotals((t) => {
    t.tests = { passed: summary.passed, failed: summary.failed, total: summary.total };
  });
  await run.setStage("lower", "done");
  const green = summary.total > 0 && summary.passed === summary.total && !stoppedReason;
  return { summary, status: green ? "green" : "partial", ...(stoppedReason ? { stoppedReason } : {}) };
}

/** The biggest ```fenced``` block in a model answer (content only), or undefined. */
export function largestFence(text: string): string | undefined {
  let best: string | undefined;
  const re = /^(`{3,})[^\n`]*\n([\s\S]*?)^\1[ \t]*$/gm;
  for (const m of text.matchAll(re)) {
    const body = m[2]!;
    if (body.trim() !== "" && (best === undefined || body.length > best.length)) best = body;
  }
  return best;
}

/** Modules from earlier waves whose tests now pass (or no longer pass) get their status updated. */
async function updateEarlier(run: Run, ir: FeatureIR, summary: TestSummary, skip: readonly string[]): Promise<void> {
  for (const m of ir.modules) {
    if (skip.includes(m.id)) continue;
    const st = run.state.modules[m.id];
    if (!st || st.status === "pending") continue;
    const ok = moduleTestsOk(summary, m.id);
    const next: ModuleStatus | undefined = ok && st.status !== "green" ? "green" : !ok && st.status === "green" ? "failed" : undefined;
    if (!next) continue;
    await run.events.emit({ type: "module_status", payload: { moduleId: m.id, status: next, attempt: st.attempts, note: "status updated from the latest test run" } });
    await run.setModule(m.id, { status: next });
  }
}
