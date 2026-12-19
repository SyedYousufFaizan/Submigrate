// CLI glue over the shared orchestration (packages/core/src/pipeline/orchestrate.ts): plain messages go to stdout and the
// review pause opens $EDITOR when the CLI runs in a terminal.
import { spawn } from "node:child_process";
import type { Run } from "@submigrate/core/run";
import { runStages as runCoreStages, type StageRunOpts, type StageRunResult } from "@submigrate/core/pipeline/orchestrate";

export { IMPLEMENTED, planStages, type PlanOpts, type StageRunOpts, type StageRunResult } from "@submigrate/core/pipeline/orchestrate";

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

/** The CLI's review pause: open $EDITOR (or $VISUAL) on the IR, only when stdin and stdout are terminals. */
export async function reviewInEditor(irPath: string): Promise<void> {
  if (process.stdin.isTTY && process.stdout.isTTY) await openEditor(irPath);
}

/** Core's runStages with the CLI defaults: messages to console.log, the review pause in $EDITOR (skipped with --yes). */
export function runStages(run: Run, o: StageRunOpts = {}): Promise<StageRunResult> {
  return runCoreStages(run, { ...o, log: o.log ?? ((l: string): void => console.log(l)), onReview: o.onReview ?? reviewInEditor });
}
