import type { Command } from "commander";
import { fail, getConfig } from "../context";

/**
 * `submigrate` with no command, in a terminal, without --json or --yes, opens the terminal app on the newest run that has
 * not finished (or its start screen). Returns false when it did not: the normal command line takes over, so scripts and
 * pipes get the help text as before.
 */
export async function openTuiIfBare(program: Command): Promise<boolean> {
  const { operands, unknown } = program.parseOptions(process.argv.slice(2));
  if (operands.length > 0 || unknown.length > 0) return false;
  const g = program.opts() as { json?: boolean; yes?: boolean };
  if (!process.stdin.isTTY || !process.stdout.isTTY || g.json || g.yes) return false;
  const { startTui } = await import("@submigrate/tui");
  await startTui({ config: getConfig(program), pick: "unfinished" });
  return true;
}

export function register(program: Command): void {
  program
    .command("tui [runId]")
    .description("Open the interactive terminal app on a run (default: the newest run; work in progress, M8 in docs/PLAN.md)")
    .option("--replay", "play the run back with its original timing instead of showing it all at once")
    .option("--speed <speed>", "replay speed: 1, 5, 20 or instant (default 5)")
    .option("--auto-quit <ms>", "quit by itself after this many ms (for smoke tests)")
    .action(async (runId: string | undefined, opts: { replay?: boolean; speed?: string; autoQuit?: string }, cmd: Command) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) fail("the terminal app needs an interactive terminal", 3);
      const { startTui, parseSpeed } = await import("@submigrate/tui");
      const speed = parseSpeed(opts.speed);
      if (opts.speed !== undefined && speed === undefined) fail('--speed must be 1, 5, 20 or instant (got "' + opts.speed + '")', 2);
      await startTui({
        config: getConfig(cmd),
        ...(runId !== undefined ? { runId } : {}),
        ...(opts.replay ? { replay: true } : {}),
        ...(speed !== undefined ? { speed } : {}),
        ...(opts.autoQuit ? { autoQuitMs: Number(opts.autoQuit) } : {}),
      });
    });
}
