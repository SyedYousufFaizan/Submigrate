import type { Command } from "commander";
import { driveRun, openRunOrExit } from "../exec";
import { globals } from "../context";

interface ResumeOpts {
  review?: boolean;
}

export function register(program: Command): void {
  program
    .command("resume")
    .description("Continue a run from its first unfinished stage (also re-checks an IR you edited)")
    .argument("<runId>", "run id (see `submigrate status`)")
    .option("--review", "pause again after lift if lift has to run")
    .action(async (runId: string, opts: ResumeOpts, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const code = await driveRun(run, globals(cmd), { finish: true, review: opts.review === true });
      if (code !== 0) process.exitCode = code;
    });
}
