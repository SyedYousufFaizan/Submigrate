import type { Command } from "commander";
import pc from "picocolors";
import { createRun } from "@submigrate/core/run";
import { pack } from "@submigrate/core/packer/pack";
import { getConfig, globals, fail } from "../context";

interface PackOpts {
  to: string;
  framework?: string;
  budget?: string;
  historyBudget?: string;
}

function parseCount(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v.replace(/[_,]/g, ""));
  if (!Number.isFinite(n) || n <= 0) fail(name + " must be a positive number", 3);
  return Math.floor(n);
}

const fmt = (n: number): string => n.toLocaleString("en-US");
const mib = (b: number): string => (b / (1024 * 1024)).toFixed(2) + " MiB";

export function register(program: Command): void {
  program
    .command("pack")
    .description("Create a run and build the packed archive (Stage 0 only)")
    .argument("<input>", "local folder or https://github.com/<owner>/<repo>")
    .requiredOption("--to <lang>", "target language (go, rust, typescript, python, …)")
    .option("--framework <f>", "target framework (optional)")
    .option("--budget <n>", "total token budget for the archive (est.)")
    .option("--history-budget <n>", "token budget for git history (est.)")
    .action(async (input: string, opts: PackOpts, cmd: Command) => {
      const g = globals(cmd);
      const cfg = getConfig(cmd);
      const budget = parseCount("--budget", opts.budget);
      const historyBudget = parseCount("--history-budget", opts.historyBudget);
      if (budget !== undefined) cfg.budgets.totalTokens = budget;
      if (historyBudget !== undefined) cfg.budgets.historyTokens = historyBudget;

      const run = await createRun(cfg, opts.framework ? { input, to: opts.to, framework: opts.framework } : { input, to: opts.to });
      if (!g.quiet) console.error(pc.dim("run " + run.id));
      const unsubscribe = run.events.subscribe((e) => {
        if (e.type !== "log" || g.quiet) return;
        const line = (e.payload.level === "warn" ? pc.yellow("! ") : pc.dim("· ")) + e.payload.message;
        console.error(line);
      });
      let manifest;
      try {
        manifest = await pack(run);
      } finally {
        unsubscribe();
        await run.events.flush();
      }

      if (g.json) {
        console.log(JSON.stringify(manifest, null, 2));
        return;
      }

      const rows = manifest.sections.map((s) => [
        String(s.id) + "  " + (s.id === 1 ? "tests" : s.id === 2 ? "source" : s.id === 3 ? "git history" : "reference (" + run.state.target.language + ")"),
        s.id === 3 ? fmt(s.files) + " commits" : fmt(s.files),
        fmt(s.estTokens),
        fmt(s.bytes),
        s.truncated ? "truncated" : "",
      ]);
      const head = ["section", "files", "est. tokens", "bytes", ""];
      const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
      const line = (cells: string[]): string =>
        cells.map((c, i) => (i === 0 || i === 4 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ").trimEnd();
      console.log(pc.bold(line(head)));
      for (const r of rows) console.log(line(r));
      console.log("");
      console.log("total        " + pc.bold(fmt(manifest.estTokens)) + " est. tokens · " + fmt(manifest.bytes) + " bytes (" + mib(manifest.bytes) + ")");
      console.log("git commits  " + fmt(manifest.git.commitsIncluded) + " of " + fmt(manifest.git.commitsTotal) + " included");
      if (manifest.reference.length > 0) {
        console.log("reference    " + manifest.reference.map((r) => r.source + " " + r.files + " files / " + fmt(r.estTokens) + " tok").join(" · "));
      }
      console.log("skipped      " + fmt(manifest.skipped.length) + " paths");
      console.log("over budget  " + (manifest.overBudget ? pc.red("yes") : "no"));
      console.log("cache key    " + pc.cyan(manifest.cacheKey));
      console.log("sha256       " + manifest.prefixSha256);
      console.log("run id       " + pc.bold(run.id));
    });
}
