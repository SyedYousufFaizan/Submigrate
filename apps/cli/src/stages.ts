// Stage orchestration for the CLI: which stages to run, in order, and what to do between them.
import { spawn } from "node:child_process";
import type { Run } from "@submigrate/core/run";
import { STAGES, type RunState, type StageName } from "@submigrate/schemas";

/** Stages that exist so far (M2). lower/verify come later. */
export const IMPLEMENTED: readonly StageName[] = ["pack", "lift", "red"];

export interface PlanOpts {
  from?: StageName;
  to?: StageName;
  force?: boolean;
}

/**
 * Ordered list of stages to run. Done stages are skipped unless `force`.
 * Once one stage has to run, every later stage in range runs too (its input changed).
 * Stages after red are not implemented yet, so the range stops at red.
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

async function runOne(run: Run, stage: StageName, o: StageRunOpts): Promise<void> {
  const fetchOpt = o.fetch ? { fetch: o.fetch } : {};
  switch (stage) {
    case "pack": {
      const { pack } = await import("@submigrate/core/packer/pack");
      await pack(run);
      return;
    }
    case "lift": {
      const { lift } = await import("@submigrate/core/pipeline/lift");
      await lift(run, { ...fetchOpt, ...(o.review ? { review: true } : {}) });
      return;
    }
    case "red": {
      const { red } = await import("@submigrate/core/pipeline/red");
      await red(run, fetchOpt);
      return;
    }
    default:
      throw new Error(stage + " is not implemented yet");
  }
}

export async function runStages(run: Run, o: StageRunOpts = {}): Promise<StageRunResult> {
  const log = o.log ?? ((l: string): void => console.log(l));
  const plan = planStages(run.state, o);
  const ran: StageName[] = [];

  const finish = async (status: "green" | "failed"): Promise<void> => {
    if (!o.finish) return;
    await run.events.emit({ type: "run_finished", payload: { status, totals: structuredClone(run.state.totals) } });
  };
  const failed = async (error: unknown, failedStage?: StageName): Promise<StageRunResult> => {
    await finish("failed");
    const r: StageRunResult = { status: "failed", ran, error };
    if (failedStage) r.failedStage = failedStage;
    return r;
  };

  if ((o.to === "lower" || o.to === "verify") || (o.from === "lower" || o.from === "verify")) {
    log("lower/verify not implemented yet");
  }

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
      await runOne(run, stage, o);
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

  await finish("green");
  return { status: "green", ran };
}
