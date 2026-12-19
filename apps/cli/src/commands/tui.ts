import type { Command } from "commander";
import { fail, getConfig } from "../context";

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
        runsDir: getConfig(cmd).runsDir,
        ...(runId !== undefined ? { runId } : {}),
        ...(opts.replay ? { replay: true } : {}),
        ...(speed !== undefined ? { speed } : {}),
        ...(opts.autoQuit ? { autoQuitMs: Number(opts.autoQuit) } : {}),
      });
    });
}
