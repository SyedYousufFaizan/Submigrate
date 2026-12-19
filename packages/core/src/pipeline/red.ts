// Stage 2: RED — a compiling target project whose tests all fail (SPEC §13.2).
import fs from "node:fs";
import path from "node:path";
import { TestSummary, type FeatureIR } from "@submigrate/schemas";
import { parseFileBlocks, type FileBlock } from "../llm/fileblocks";
import { redFileList, redHealTask, redTask } from "../llm/prompts";
import { redactError } from "../util/redact";
import { tail } from "../util/proc";
import { getPreset } from "../toolchain/presets";
import { safeWriteFile, ToolchainRunner } from "../toolchain/runner";
import { summarizeTests } from "../toolchain/attribution";
import { throwIfCancelled } from "../util/cancel";
import type { Run } from "../run";
import { readIR } from "./lift";
import { openSavantSession, type SavantSession } from "./savant-session";

export const MAX_HEAL_ROUNDS = 2;
/** Above this many characters the heal prompt only carries the files named in compile errors. */
const HEAL_FILES_CHAR_CAP = 300_000;
const SKIP_COPY = new Set(["node_modules", ".venv", "target", "__pycache__", ".pytest_cache", ".git"]);

export class RedError extends Error {
  override name = "RedError";
}

export interface RedOptions {
  fetch?: typeof fetch;
  /** Test hook. */
  session?: SavantSession;
  /** Cancels the stage between steps (RunCancelledError); the stage is marked failed so `resume` runs it again. */
  signal?: AbortSignal;
}

/** Write FILE blocks into the workspace. Returns the paths written; unsafe or protected paths become warnings. */
async function applyBlocks(
  run: Run,
  workspace: string,
  answer: string,
  protectedPaths: ReadonlySet<string>,
  files: Map<string, string>,
): Promise<string[]> {
  const parsed = parseFileBlocks(answer);
  const written: string[] = [];
  const warn = (message: string): Promise<unknown> => run.events.emit({ type: "log", payload: { level: "warn", message } });
  for (const w of parsed.warnings) await warn(w);
  for (const r of parsed.rejected) await warn("ignored FILE block " + JSON.stringify(r.path) + ": " + r.reason);
  for (const f of parsed.files) {
    if (protectedPaths.has(f.path)) {
      await warn("ignored FILE block " + f.path + ": this file is written by SubMigrate and must not be changed");
      continue;
    }
    try {
      safeWriteFile(workspace, f.path, f.content);
    } catch (e) {
      await warn("ignored FILE block " + f.path + ": " + (e instanceof Error ? e.message : String(e)));
      continue;
    }
    files.set(f.path, f.content);
    written.push(f.path);
  }
  if (written.length > 0) await run.events.emit({ type: "files_written", payload: { by: "savant", paths: written } });
  return written;
}

function currentFiles(files: Map<string, string>, errorFiles: ReadonlySet<string>): FileBlock[] {
  const all = [...files.entries()].map(([p, content]) => ({ path: p, content }));
  const total = all.reduce((n, f) => n + f.content.length, 0);
  if (total <= HEAL_FILES_CHAR_CAP) return all;
  const picked = all.filter((f) => [...errorFiles].some((e) => e === f.path || e.endsWith("/" + f.path) || f.path.endsWith("/" + e)));
  return picked.length > 0 ? picked : all.slice(0, 20);
}

async function copyDir(from: string, to: string): Promise<void> {
  await fs.promises.rm(to, { recursive: true, force: true });
  await fs.promises.cp(from, to, { recursive: true, filter: (src) => !SKIP_COPY.has(path.basename(src)) });
}

async function failRed(run: Run, e: unknown): Promise<never> {
  const message = redactError(e);
  try {
    await run.events.emit({ type: "error", payload: { stage: "red", message } });
    await run.setStage("red", "failed", message);
  } catch {
    // keep the original error
  }
  throw e;
}

/** SPEC §13.2. Returns the baseline TestSummary. Throws RedError when the project never compiles. */
export async function red(run: Run, opts: RedOptions = {}): Promise<TestSummary> {
  await run.setStage("red", "running");
  try {
    if (run.state.stages.lift.status !== "done") throw new RedError("lift has not finished for this run; run `submigrate lift " + run.id + "` first");
    if (run.state.awaitingReview) throw new RedError("the IR is waiting for review: edit ir/feature_ir.json, then `submigrate resume " + run.id + "`");
    const { ir } = await readIR(run);
    const target = run.state.target.language;
    const preset = getPreset(target);
    const tc = ir.targetToolchain;
    const workspace = run.path("workspace");
    const say = (message: string, level: "info" | "warn" = "info"): void => {
      void run.events.emit({ type: "log", payload: { level, message } }).catch(() => undefined);
    };

    // fresh workspace: RED is the start of the target project
    await fs.promises.rm(workspace, { recursive: true, force: true });
    await fs.promises.rm(run.path("stubs"), { recursive: true, force: true });
    await fs.promises.mkdir(workspace, { recursive: true });

    const cancelled = (): void => throwIfCancelled(opts.signal);
    const runner = new ToolchainRunner(tc, workspace, run.cfg.limits, {
      onCommand: (cmd) => say("$ " + cmd + "   (in workspace/)"),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    const manifests = await runner.writeManifests();
    const guard = await runner.writeGuard(preset, ir.packageName);
    const protectedPaths = new Set<string>([...manifests, ...(guard ? [guard] : [])]);
    if (protectedPaths.size > 0) say("wrote " + [...protectedPaths].join(", "));

    if (tc.setupCmds.length > 0) {
      const setup = await runner.setup();
      cancelled();
      if (!setup.ok) throw new RedError("setup command failed (" + (setup.failedCmd ?? "?") + "):\n" + tail(setup.output, 4000));
    }

    const session = opts.session ?? (await openSavantSession(run, { fetch: opts.fetch, ...(opts.signal ? { signal: opts.signal } : {}) }));
    const files = new Map<string, string>();
    const expected = redFileList(ir, preset, [...protectedPaths]);

    const first = await session.call("red", redTask({ ir, ...(preset ? { preset } : {}), existingFiles: [...protectedPaths] }), { effort: "high", maxTokens: 100_000 });
    await applyBlocks(run, workspace, first.text, protectedPaths, files);
    let missing = expected.filter((p) => !files.has(p));
    if (missing.length > 0) say("Savant did not write: " + missing.join(", "), "warn");

    // build, healing up to MAX_HEAL_ROUNDS times
    let round = 0;
    for (;;) {
      cancelled();
      const build = await runner.build();
      cancelled();
      await run.events.emit({
        type: "build_result",
        payload: { phase: round === 0 ? "red" : "heal", ok: build.ok, durationMs: build.durationMs, errorCount: build.errors.length, outputTail: tail(build.output, 8000) },
      });
      if (build.ok) break;
      if (round >= MAX_HEAL_ROUNDS) {
        throw new RedError("the target project still does not compile after " + MAX_HEAL_ROUNDS + " heal rounds:\n" + tail(build.output, 3000));
      }
      round++;
      say("build failed; asking Savant to fix it (heal round " + round + " of " + MAX_HEAL_ROUNDS + ")", "warn");
      const errorFiles = new Set(build.errors.map((e) => e.file));
      const note = missing.length > 0 ? "These expected files are missing and must be written in full: " + missing.join(", ") : undefined;
      const heal = await session.call(
        "red-heal",
        redHealTask({ buildCmd: tc.buildCmd, buildOutput: build.output, currentFiles: currentFiles(files, errorFiles), round, ...(note ? { note } : {}) }),
        { effort: "high", maxTokens: 100_000 },
      );
      await applyBlocks(run, workspace, heal.text, protectedPaths, files);
      missing = expected.filter((p) => !files.has(p));
    }

    // baseline test run: everything should fail
    const result = await runner.test();
    cancelled();
    const summary = TestSummary.parse(summarizeTests(result, ir.modules));
    await run.events.emit({ type: "red_baseline", payload: { passed: summary.passed, failed: summary.failed, total: summary.total } });
    await run.events.emit({
      type: "test_progress",
      payload: { phase: "red", passed: summary.passed, failed: summary.failed, total: summary.total, byModule: summary.byModule },
    });
    if (result.buildFailed) say("the test command reported a build failure: " + tail(result.output, 600), "warn");
    if (summary.passed > 0) say("RED baseline: " + summary.passed + " test(s) already pass with stub bodies (expected 0)", "warn");
    if (summary.total < 3 * ir.modules.length) {
      say("RED baseline: only " + summary.total + " tests for " + ir.modules.length + " modules (wanted at least " + 3 * ir.modules.length + ")", "warn");
    }
    const empty = ir.modules.filter((m) => (summary.byModule[m.id]?.total ?? 0) === 0).map((m) => m.id);
    if (empty.length > 0) say("no tests were attributed to: " + empty.join(", ") + " (check testNamePrefix)", "warn");

    await copyDir(workspace, run.path("stubs"));
    await fs.promises.mkdir(run.path("reports"), { recursive: true });
    await fs.promises.writeFile(run.path("reports", "red.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
    await run.updateTotals((t) => {
      t.tests = { passed: summary.passed, failed: summary.failed, total: summary.total };
    });
    await run.setStage("red", "done");
    return summary;
  } catch (e) {
    return failRed(run, e);
  }
}

export type { FeatureIR };
