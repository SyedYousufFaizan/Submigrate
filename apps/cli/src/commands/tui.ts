import type { Command } from "commander";
import { fail } from "../context";

export function register(program: Command): void {
  program
    .command("tui")
    .description("Open the interactive terminal app (work in progress: M8 in docs/PLAN.md)")
    .option("--auto-quit <ms>", "quit by itself after this many ms (for smoke tests)")
    .action(async (opts: { autoQuit?: string }) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) fail("the terminal app needs an interactive terminal", 3);
      const { startTui } = await import("@submigrate/tui");
      await startTui(opts.autoQuit ? { autoQuitMs: Number(opts.autoQuit) } : {});
    });
}
