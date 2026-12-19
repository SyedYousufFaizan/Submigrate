import type { Command } from "commander";
import { driveRun, openRunOrExit } from "../exec";
import { globals } from "../context";

interface VerifyOpts {
  looseErrors?: boolean;
  regenerateOracles?: boolean;
}

export function register(program: Command): void {
  program
    .command("verify")
    .description("Stage 4: run the original and the migrated code on the same test vectors, compare the results and time both")
    .argument("<runId>", "run id (see `submigrate status`)")
    .option("--loose-errors", "two errors match even when their categories differ")
    .option("--regenerate-oracles", "ask Savant to write the oracle programs again")
    .option("--force", "accepted for compatibility (verify always runs again)")
    .action(async (runId: string, opts: VerifyOpts, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const code = await driveRun(run, globals(cmd), {
        from: "verify",
        to: "verify",
        force: true,
        ...(opts.looseErrors ? { looseErrors: true } : {}),
        ...(opts.regenerateOracles ? { regenerateOracles: true } : {}),
      });
      if (code !== 0) process.exitCode = code;
    });
}
