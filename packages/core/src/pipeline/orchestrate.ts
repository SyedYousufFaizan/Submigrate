// Stage orchestration (moved from apps/cli/src/stages.ts, TUI_PLAN.md §4.3): which stages to run, in order, and what to do
// between them. Shared by the CLI and the TUI. Nothing here touches the terminal: messages go to `log`, the review pause
// goes to `onReview`, and cancellation comes in through `signal`.
import { STAGES, type RunState, type StageName } from "@submigrate/schemas";
import type { Run } from "../run";
import { isCancellation, RunCancelledError } from "../util/cancel";

/** Every stage is implemented (M4). */
export const IMPLEMENTED: readonly StageName[] = ["pack", "lift", "red", "lower", "verify"];

export interface PlanOpts {
  from?: StageName;
  to?: StageName;
  force?: boolean;
}

/**
 * Ordered list of stages to run. Done stages are skipped unless `force`.
 * Once one stage has to run, every later stage in range runs too (its input changed).
 */
export function planStages(state: Pick<RunState, "stages">, o: PlanOpts = {}): StageName[] {
  const last = IMPLEMENTED.length - 1;
  const fromIdx = o.from ? STAGES.indexOf(o.from) : 0;
  const toIdx = Math.min(o.to ? STAGES.indexOf(o.to) : last, last);
  const range = STAGES.slice(fromIdx, toIdx + 1);
  if (o.force) return range;
  const plan: StageName[] = [];
  for (const s of range) {
    if (plan.length > 0 || state.stages[s].status !== "done") plan.push(s);
  }
  return plan;
}

export interface StageRunOpts extends PlanOpts {
  review?: boolean;
  fetch?: typeof fetch;
  /** --yes: never call onReview (never open an editor or prompt). */
  yes?: boolean;
  /** Emit run_finished at the end (used by `run` and `resume`). Not emitted on a review pause. */
  finish?: boolean;
  /** lower: parallel workers per wave (default from config). */
  concurrency?: number;
  /** verify: errors match even when their categories differ. */
  looseErrors?: boolean;
  /** verify: ask Savant for new oracle programs. */
  regenerateOracles?: boolean;
  /** Where plain messages go. Default: nowhere (the CLI passes console.log). */
  log?: (line: string) => void;
  /**
   * Review pause: called with the path of ir/feature_ir.json after lift wrote it for review (unless `yes`). The run stops
   * after the hook resolves either way; `resume` re-checks the edited IR. The CLI opens $EDITOR here when it runs in a
   * terminal; without a hook nothing happens (non-interactive).
   */
  onReview?: (irPath: string) => Promise<void>;
  /**
   * Cancels the run at the next safe point: between stages, lower waves, module attempts and fix rounds, and between verify
   * rounds (an in-flight model call is aborted, a running build or test is killed). The stage that was running is marked
   * failed ("run cancelled") so `resume` runs it again; the result has `cancelled: true`.
   */
  signal?: AbortSignal;
}

export interface StageRunResult {
  status: "green" | "partial" | "failed";
  ran: StageName[];
  /** Set when status is "failed". */
  error?: unknown;
  /** Stage that failed. */
  failedStage?: StageName;
  /** The run was cancelled through `signal` (status is "failed", error is a RunCancelledError). */
  cancelled?: true;
}

/** Runs one stage. "partial" means it finished but not everything passed (lower). */
async function runOne(run: Run, stage: StageName, o: StageRunOpts, log: (line: string) => void): Promise<"green" | "partial"> {
  const fetchOpt = o.fetch ? { fetch: o.fetch } : {};
  const sig = o.signal ? { signal: o.signal } : {};
  switch (stage) {
    case "pack": {
      const { pack } = await import("../packer/pack");
      await pack(run);
      return "green";
    }
    case "lift": {
      const { lift } = await import("./lift");
      await lift(run, { ...fetchOpt, ...(o.review ? { review: true } : {}), ...sig });
      return "green";
    }
    case "red": {
      const { red } = await import("./red");
      await red(run, { ...fetchOpt, ...sig });
      return "green";
    }
    case "lower": {
      const { lower } = await import("./lower");
      const res = await lower(run, { ...fetchOpt, ...(o.concurrency ? { concurrency: o.concurrency } : {}), ...sig });
      const s = res.summary;
      log("lower finished: " + s.passed + "/" + s.total + " tests passing" + (res.stoppedReason ? " (stopped early: " + res.stoppedReason + ")" : ""));
      return res.status;
    }
    case "verify": {
      const { verify } = await import("./verify");
      const res = await verify(run, { ...fetchOpt, ...(o.looseErrors ? { looseErrors: true } : {}), ...(o.regenerateOracles ? { regenerateOracles: true } : {}), ...sig });
      const r = res.report;
      log(
        "verify finished: " + r.matched + "/" + r.vectors + " vectors match (" + r.parityPct + "%) · " + r.pair + " · source " + r.timing.sourceMs.toFixed(1) +
          " ms vs target " + r.timing.targetMs.toFixed(1) + " ms (in-process, " + r.timing.iterations + " iterations, median of 3) · " + (r.timing.speedupX >= 1 ? r.timing.speedupX + "× faster" : "target is slower"),
      );
      return res.status;
    }
    default:
      throw new Error(stage + " is not implemented yet");
  }
}

export async function runStages(run: Run, o: StageRunOpts = {}): Promise<StageRunResult> {
  const log = o.log ?? ((): void => undefined);
  const plan = planStages(run.state, o);
  const ran: StageName[] = [];
  let partial = false;

  const finish = async (status: "green" | "partial" | "failed"): Promise<void> => {
    if (!o.finish) return;
    await run.events.emit({ type: "run_finished", payload: { status, totals: structuredClone(run.state.totals) } });
  };
  const failed = async (error: unknown, failedStage?: StageName): Promise<StageRunResult> => {
    await finish("failed");
    const r: StageRunResult = { status: "failed", ran, error };
    if (failedStage) r.failedStage = failedStage;
    return r;
  };
  /** Cancelled before `stage` started (started = false) or while it ran: leave it so that `resume` runs it again. */
  const cancelled = async (stage: StageName, started: boolean, err?: unknown): Promise<StageRunResult> => {
    const error = err instanceof RunCancelledError ? err : new RunCancelledError();
    // The stage functions mark themselves failed on any error; this is the safety net for one that did not.
    if (started && run.state.stages[stage].status === "running") await run.setStage(stage, "failed", error.message);
    await run.events.emit({
      type: "log",
      payload: { level: "warn", message: "run cancelled " + (started ? "during " : "before ") + stage + "; resume continues from " + stage },
    });
    const r = await failed(error, stage);
    r.cancelled = true;
    return r;
  };


  // Reset what is about to be redone (and, with --force, everything downstream) so the stage functions start clean.
  const firstIdx = plan[0] ? STAGES.indexOf(plan[0]) : STAGES.length;
  for (const s of STAGES.slice(firstIdx)) {
    const redo = plan.includes(s) || o.force;
    if (redo && run.state.stages[s].status !== "pending") await run.setStage(s, "pending");
  }
  if (plan.includes("lift") && run.state.awaitingReview) {
    run.state.awaitingReview = false;
    await run.save();
  }

  // A human edited the IR during a review pause: re-check it before going on.
  if (run.state.awaitingReview) {
    try {
      const { revalidateIR } = await import("./lift");
      await revalidateIR(run);
      log("IR re-checked ok");
    } catch (err) {
      return failed(err, "lift");
    }
  }

  if (plan.length === 0) log("nothing to run: those stages are already done (use --force to redo them)");

  for (const stage of plan) {
    if (o.signal?.aborted) return cancelled(stage, false);
    const prev = STAGES[STAGES.indexOf(stage) - 1];
    if (prev && run.state.stages[prev].status !== "done") {
      return failed(new Error("cannot run " + stage + ": " + prev + " has not finished (run: submigrate " + prev + " " + run.id + ")"), stage);
    }
    try {
      if ((await runOne(run, stage, o, log)) === "partial") partial = true;
    } catch (err) {
      if (isCancellation(err, o.signal)) return cancelled(stage, true, err);
      return failed(err, stage);
    }
    ran.push(stage);

    if (stage === "lift" && run.state.awaitingReview) {
      const irPath = run.path("ir", "feature_ir.json");
      log("IR written for review: " + irPath);
      if (!o.yes && o.onReview) await o.onReview(irPath);
      log("edit it, then: submigrate resume " + run.id);
      return { status: "partial", ran };
    }
  }

  await finish(partial ? "partial" : "green");
  return { status: partial ? "partial" : "green", ran };
}
