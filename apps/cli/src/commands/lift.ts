import type { Command } from "commander";
import { driveRun, openRunOrExit } from "../exec";
import { globals } from "../context";

interface LiftOpts {
  force?: boolean;
  review?: boolean;
}

export function register(program: Command): void {
  program
    .command("lift")
    .description("Stage 1: ask Savant for the feature IR and test vectors of an existing run")
    .argument("<runId>", "run id (see `submigrate status`)")
    .option("--force", "redo this stage and every later one")
    .option("--review", "stop after lift so you can edit ir/feature_ir.json, then `resume`")
    .action(async (runId: string, opts: LiftOpts, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const code = await driveRun(run, globals(cmd), { from: "lift", to: "lift", force: opts.force === true, review: opts.review === true });
      if (code !== 0) process.exitCode = code;
    });
}
