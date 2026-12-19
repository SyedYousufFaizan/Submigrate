// Stage orchestration for the CLI: which stages to run, in order, and what to do between them.
import { spawn } from "node:child_process";
import type { Run } from "@submigrate/core/run";
import { STAGES, type RunState, type StageName } from "@submigrate/schemas";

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
  /** --yes: never open an editor or prompt. */
  yes?: boolean;
  /** Emit run_finished at the end (used by `run` and `resume`). Not emitted on a review pause. */
  finish?: boolean;
  /** lower: parallel workers per wave (default from config). */
  concurrency?: number;
  /** verify: errors match even when their categories differ. */
  looseErrors?: boolean;
  /** verify: ask Savant for new oracle programs. */
  regenerateOracles?: boolean;
  /** Where plain messages go. Default console.log. */
  log?: (line: string) => void;
}

export interface StageRunResult {
  status: "green" | "partial" | "failed";
  ran: StageName[];
  /** Set when status is "failed". */
  error?: unknown;
  /** Stage that failed. */
  failedStage?: StageName;
}

function openEditor(file: string): Promise<void> {
  const editor = process.env.EDITOR ?? process.env.VISUAL;
  if (!editor) return Promise.resolve();
  const [cmd, ...args] = editor.split(/\s+/).filter(Boolean);
  if (!cmd) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const p = spawn(cmd, [...args, file], { stdio: "inherit" });
    p.on("error", () => resolve());
    p.on("exit", () => resolve());
  });
}

/** Runs one stage. "partial" means it finished but not everything passed (lower). */
async function runOne(run: Run, stage: StageName, o: StageRunOpts): Promise<"green" | "partial"> {
  const fetchOpt = o.fetch ? { fetch: o.fetch } : {};
  switch (stage) {
    case "pack": {
      const { pack } = await import("@submigrate/core/packer/pack");
      await pack(run);
      return "green";
    }
    case "lift": {
      const { lift } = await import("@submigrate/core/pipeline/lift");
      await lift(run, { ...fetchOpt, ...(o.review ? { review: true } : {}) });
      return "green";
    }
    case "red": {
      const { red } = await import("@submigrate/core/pipeline/red");
      await red(run, fetchOpt);
      return "green";
    }
    case "lower": {
      const { lower } = await import("@submigrate/core/pipeline/lower");
      const res = await lower(run, { ...fetchOpt, ...(o.concurrency ? { concurrency: o.concurrency } : {}) });
      const s = res.summary;
      (o.log ?? console.log)("lower finished: " + s.passed + "/" + s.total + " tests passing" + (res.stoppedReason ? " (stopped early: " + res.stoppedReason + ")" : ""));
      return res.status;
    }
    case "verify": {
      const { verify } = await import("@submigrate/core/pipeline/verify");
      const res = await verify(run, { ...fetchOpt, ...(o.looseErrors ? { looseErrors: true } : {}), ...(o.regenerateOracles ? { regenerateOracles: true } : {}) });
      const r = res.report;
      (o.log ?? console.log)(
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
  const log = o.log ?? ((l: string): void => console.log(l));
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
      const { revalidateIR } = await import("@submigrate/core/pipeline/lift");
      await revalidateIR(run);
      log("IR re-checked ok");
    } catch (err) {
      return failed(err, "lift");
    }
  }

  if (plan.length === 0) log("nothing to run: those stages are already done (use --force to redo them)");

  for (const stage of plan) {
    const prev = STAGES[STAGES.indexOf(stage) - 1];
    if (prev && run.state.stages[prev].status !== "done") {
      return failed(new Error("cannot run " + stage + ": " + prev + " has not finished (run: submigrate " + prev + " " + run.id + ")"), stage);
    }
    try {
      if ((await runOne(run, stage, o)) === "partial") partial = true;
    } catch (err) {
      return failed(err, stage);
    }
    ran.push(stage);

    if (stage === "lift" && run.state.awaitingReview) {
      const irPath = run.path("ir", "feature_ir.json");
      log("IR written for review: " + irPath);
      if (!o.yes && process.stdin.isTTY && process.stdout.isTTY) await openEditor(irPath);
      log("edit it, then: submigrate resume " + run.id);
      return { status: "partial", ran };
    }
  }

  await finish(partial ? "partial" : "green");
  return { status: partial ? "partial" : "green", ran };
}
