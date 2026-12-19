import type { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { ConfigError, workerLabel, type Config } from "@submigrate/core/config";
import { createRun } from "@submigrate/core/run";
import type { WorkerSpec } from "@submigrate/schemas";
import { fail, getConfig, globals } from "../context";
import { driveRun, exitWith } from "../exec";

interface RunOpts {
  to?: string;
  framework?: string;
  worker?: string;
  review?: boolean;
  budget?: string;
  historyBudget?: string;
  // Accepted for SPEC §15 compatibility; the M2 stages do not use it yet.
  looseErrors?: boolean;
  force?: boolean;
}

function parseCount(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v.replace(/[_,]/g, ""));
  if (!Number.isFinite(n) || n <= 0) fail(name + " must be a positive number", 3);
  return Math.floor(n);
}

/** `--worker kind[:model]` → WorkerSpec. Throws ConfigError on an unknown kind or a missing model. */
export function parseWorker(spec: string, current: WorkerSpec): WorkerSpec {
  const i = spec.indexOf(":");
  const kind = (i < 0 ? spec : spec.slice(0, i)).trim().toLowerCase();
  const model = i < 0 ? "" : spec.slice(i + 1).trim();
  switch (kind) {
    case "claude":
      return { kind: "claude", model: model || "claude-opus-5-5", effort: current.kind === "claude" ? current.effort : "high" };
    case "openai": {
      if (!model) throw new ConfigError("--worker openai needs a model: --worker openai:<model>");
      return current.kind === "openai" && current.baseURL ? { kind: "openai", model, baseURL: current.baseURL } : { kind: "openai", model };
    }
    case "gemini":
      if (!model) throw new ConfigError("--worker gemini needs a model: --worker gemini:<model>");
      return { kind: "gemini", model };
    case "savant-low":
      return { kind: "savant-low" };
    case "savant":
      return { kind: "savant" };
    default:
      throw new ConfigError("unknown worker '" + kind + "' (use claude[:model], openai:<model>, gemini:<model>, savant or savant-low)");
  }
}

interface Answers {
  input: string;
  to: string;
  review: boolean;
}

async function wizard(have: { input?: string; to?: string; review?: boolean }): Promise<Answers> {
  p.intro(pc.cyan("submigrate"));
  const cancelled = (): never => {
    p.cancel("cancelled");
    return process.exit(1);
  };
  let input = have.input;
  if (!input) {
    const v = await p.text({
      message: "Repo to migrate (local folder or https://github.com/<owner>/<repo>)",
      validate: (x) => (x && x.trim() ? undefined : "required"),
    });
    if (p.isCancel(v)) return cancelled();
    input = v.trim();
  }
  let to = have.to;
  if (!to) {
    const v = await p.select<string>({
      message: "Target language",
      options: [
        { value: "go", label: "Go" },
        { value: "rust", label: "Rust" },
        { value: "typescript", label: "TypeScript" },
        { value: "python", label: "Python" },
        { value: "other", label: "Other…" },
      ],
    });
    if (p.isCancel(v)) return cancelled();
    if (v === "other") {
      const o = await p.text({ message: "Target language", validate: (x) => (x && x.trim() ? undefined : "required") });
      if (p.isCancel(o)) return cancelled();
      to = o.trim();
    } else {
      to = v;
    }
  }
  let review = have.review === true;
  if (!have.review) {
    const v = await p.confirm({ message: "Pause after lift so you can review the IR?", initialValue: false });
    if (p.isCancel(v)) return cancelled();
    review = v;
  }
  p.outro("starting");
  return { input, to, review };
}

export function register(program: Command): void {
  program
    .command("run")
    .description("Create a run and execute all stages (pack → lift → red so far)")
    .argument("[input]", "local folder or https://github.com/<owner>/<repo>")
    .option("--to <lang>", "target language (go, rust, typescript, python, …)")
    .option("--framework <f>", "target framework (optional)")
    .option("--worker <kind[:model]>", "worker: claude[:model], openai:<model>, gemini:<model>, savant or savant-low")
    .option("--review", "pause after lift so you can edit the IR, then `resume`")
    .option("--budget <n>", "total token budget for the archive (est.)")
    .option("--history-budget <n>", "token budget for git history (est.)")
    .option("--loose-errors", "accepted for compatibility; not used yet")
    .option("--force", "accepted for compatibility (a new run has nothing to redo)")
    .action(async (inputArg: string | undefined, opts: RunOpts, cmd: Command) => {
      const g = globals(cmd);
      let input = inputArg;
      let to = opts.to;
      let review = opts.review === true;
      if (!input || !to) {
        if (process.stdin.isTTY && process.stdout.isTTY && !g.yes) {
          const a = await wizard({ ...(input ? { input } : {}), ...(to ? { to } : {}), ...(opts.review ? { review: true } : {}) });
          input = a.input;
          to = a.to;
          review = a.review;
        } else {
          return fail("missing " + (!input ? "<input>" : "--to <lang>") + ". usage: submigrate run <repo> --to <lang>", 3);
        }
      }

      let cfg: Config;
      let run;
      try {
        cfg = getConfig(cmd);
        const budget = parseCount("--budget", opts.budget);
        const historyBudget = parseCount("--history-budget", opts.historyBudget);
        if (budget !== undefined) cfg.budgets.totalTokens = budget;
        if (historyBudget !== undefined) cfg.budgets.historyTokens = historyBudget;
        if (opts.worker) cfg.worker = parseWorker(opts.worker, cfg.worker);
        run = await createRun(cfg, opts.framework ? { input, to, framework: opts.framework } : { input, to });
      } catch (err) {
        return exitWith(err);
      }
      if (opts.worker) {
        run.state.workerLabel = workerLabel(cfg.worker);
        await run.save();
      }
      if (!g.quiet) console.error(pc.dim("run " + run.id));

      const code = await driveRun(run, g, { finish: true, review, force: opts.force === true }, true);
      if (code === 0 && !g.quiet) console.error(pc.dim("lower/verify not implemented yet"));
      if (code !== 0) process.exitCode = code;
    });
}
