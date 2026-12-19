import readline from "node:readline";
import type { Command } from "commander";
import pc from "picocolors";
import { askOracle } from "@submigrate/core/pipeline/oracle";
import { openSavantSession, type SavantSession } from "@submigrate/core/pipeline/savant-session";
import type { Run } from "@submigrate/core/run";
import { formatMs, formatTokens, formatUsd } from "@submigrate/schemas/view";
import { globals, type GlobalOpts } from "../context";
import { exitWith, openRunOrExit } from "../exec";

/** One human question to the whole-repository oracle (warm Savant call, purpose "chat"). */
async function askOnce(run: Run, session: SavantSession, question: string, g: GlobalOpts): Promise<void> {
  const info = (l: string): void => void process.stderr.write(l + "\n");
  if (!g.quiet) info(pc.dim("asking Savant (warm cache) — a large archive can take a few minutes…"));
  const a = await askOracle(run, session, question, { purpose: "chat" });
  await run.events.flush();
  if (g.json) {
    process.stdout.write(JSON.stringify(a) + "\n");
    return;
  }
  process.stdout.write(a.answer.replace(/\n*$/, "\n"));
  const u = a.usage;
  const cached = u && u.promptTokens > 0 ? " (" + ((u.cachedTokens / u.promptTokens) * 100).toFixed(1) + "% cached)" : "";
  if (!g.quiet) info(pc.dim(a.qid + " · " + formatTokens(u?.promptTokens ?? 0) + " prompt" + cached + " · " + formatUsd(a.costUsd) + " · " + formatMs(a.durationMs)));
}

export function register(program: Command): void {
  program
    .command("ask")
    .description("Ask the whole-repository oracle one question about the original code")
    .argument("<runId>", "run id (see `submigrate status`)")
    .argument("<question...>", "the question")
    .action(async (runId: string, words: string[], _o: unknown, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      try {
        const session = await openSavantSession(run);
        await askOnce(run, session, words.join(" "), globals(cmd));
      } catch (err) {
        exitWith(err);
      }
    });

  program
    .command("chat")
    .description("Talk to the whole-repository oracle (empty line, 'exit' or Ctrl-D to quit)")
    .argument("<runId>", "run id (see `submigrate status`)")
    .action(async (runId: string, _o: unknown, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const g = globals(cmd);
      let session: SavantSession;
      try {
        session = await openSavantSession(run);
      } catch (err) {
        return exitWith(err);
      }
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY === true });
      rl.setPrompt(pc.cyan("you› "));
      process.stderr.write(pc.dim("chatting with the oracle for " + run.id + " — it can see the whole original repository, its tests and git history\n"));
      rl.prompt();
      for await (const line of rl) {
        const q = line.trim();
        if (q === "" || q === "exit" || q === "quit") break;
        try {
          await askOnce(run, session, q, g);
        } catch (err) {
          process.stderr.write(pc.red("error: " + (err instanceof Error ? err.message : String(err))) + "\n");
        }
        rl.prompt();
      }
      rl.close();
    });
}
