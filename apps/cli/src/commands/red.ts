import type { Command } from "commander";
import { driveRun, openRunOrExit } from "../exec";
import { globals } from "../context";

interface RedOpts {
  force?: boolean;
}

export function register(program: Command): void {
  program
    .command("red")
    .description("Stage 2: write the stubs and tests and check that the project builds")
    .argument("<runId>", "run id (see `submigrate status`)")
    .option("--force", "redo this stage and every later one")
    .action(async (runId: string, opts: RedOpts, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const code = await driveRun(run, globals(cmd), { from: "red", to: "red", force: opts.force === true });
      if (code !== 0) process.exitCode = code;
    });
}
