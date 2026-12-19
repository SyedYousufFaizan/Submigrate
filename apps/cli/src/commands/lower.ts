import type { Command } from "commander";
import { driveRun, openRunOrExit } from "../exec";
import { fail, globals } from "../context";

interface LowerOpts {
  concurrency?: string;
}

export function register(program: Command): void {
  program
    .command("lower")
    .description("Stage 3: coder workers implement every module, wave by wave, until the tests pass (green modules are skipped)")
    .argument("<runId>", "run id (see `submigrate status`)")
    .option("--concurrency <n>", "parallel workers per wave (default SUBMIGRATE_WORKER_CONCURRENCY or 4)")
    .action(async (runId: string, opts: LowerOpts, cmd: Command) => {
      let concurrency: number | undefined;
      if (opts.concurrency !== undefined) {
        concurrency = Number(opts.concurrency);
        if (!Number.isInteger(concurrency) || concurrency < 1) fail("--concurrency must be a whole number of at least 1", 3);
      }
      const run = await openRunOrExit(cmd, runId);
      // lower always runs again when asked: modules that are already green are skipped inside the stage.
      const code = await driveRun(run, globals(cmd), { from: "lower", to: "lower", force: true, ...(concurrency ? { concurrency } : {}) });
      if (code !== 0) process.exitCode = code;
    });
}
