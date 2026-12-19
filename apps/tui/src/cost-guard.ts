// The cost guard (TUI_PLAN §5.2): which commands ask "are you sure?" before they spend Savant money, and what the question says.
// Plain TS: the controller decides when to ask, the dialog only shows the text built here.
import type { StageName } from "@submigrate/schemas";
import { formatUsd } from "@submigrate/schemas/view";
import type { DialogState } from "./store";

/** Stages that call Savant. pack only reads the repo. */
export const PAID_STAGES: readonly StageName[] = ["lift", "red", "lower", "verify"];

/** PLAN rule: ask the human above $10 per run or $40 per day. */
export const RUN_LIMIT_USD = 10;
export const DAY_LIMIT_USD = 40;
export const TYPICAL_COST_TEXT = "typical full migration so far: about $1–2";

/** Whether running these stages calls Savant, so the user is asked first. */
export function needsCostGuard(stages: readonly StageName[]): boolean {
  return stages.some((s) => PAID_STAGES.includes(s));
}

export interface SpendSummary {
  usd: number;
  runs: number;
}

/** Same calendar day in the user's time zone. */
function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Savant spend of the runs created today: the sum of totals.savant.costUsd over runs whose run.json createdAt is today. */
export function spendToday(runs: readonly { createdAt: string; totals: { savant: { costUsd: number } } }[], now: Date): SpendSummary {
  let usd = 0;
  let count = 0;
  for (const r of runs) {
    const created = new Date(r.createdAt);
    if (Number.isNaN(created.getTime()) || !sameLocalDay(created, now)) continue;
    usd += r.totals.savant.costUsd;
    count++;
  }
  return { usd, runs: count };
}

export interface CostQuestion {
  /** The question, e.g. "Run lower on jmespath-py-go-20261219-101436?" */
  title: string;
  /** What will run, one line each (stages, input, worker…). */
  what: string[];
  /** Stages that will run (only the Savant ones are listed in the "calls Savant" line). */
  stages: readonly StageName[];
  today: SpendSummary;
  /** SUBMIGRATE_MAX_RUN_USD from the config. */
  runLimitUsd: number;
  /** What this run has already spent on Savant (0 for a new run). */
  runSpentUsd?: number;
}

export function costDialog(q: CostQuestion): Omit<DialogState, "id"> {
  const paid = q.stages.filter((s) => PAID_STAGES.includes(s));
  const lines = [...q.what];
  lines.push("calls Savant in: " + (paid.length > 0 ? paid.join(" → ") : "no stage"));
  lines.push("Savant spend today so far: " + formatUsd(q.today.usd) + " (" + q.today.runs + " run" + (q.today.runs === 1 ? "" : "s") + ")");
  if (q.runSpentUsd !== undefined && q.runSpentUsd > 0) lines.push("this run has spent " + formatUsd(q.runSpentUsd) + " already");
  lines.push("per-run limit: " + formatUsd(q.runLimitUsd) + " (SUBMIGRATE_MAX_RUN_USD): a stage stops when the run reaches it");
  lines.push(TYPICAL_COST_TEXT);
  const warnings: string[] = [];
  if (q.today.usd > DAY_LIMIT_USD) {
    warnings.push("Savant spend today is already " + formatUsd(q.today.usd) + ", over the $" + DAY_LIMIT_USD + " a day the plan allows without asking again. Only go on if you mean to.");
  }
  if (q.runLimitUsd > RUN_LIMIT_USD) {
    warnings.push("your per-run limit " + formatUsd(q.runLimitUsd) + " is above the $" + RUN_LIMIT_USD + " per run the plan allows without asking again.");
  }
  return { title: q.title, lines, warnings, hint: "y / Enter: go on · n / Esc: cancel" };
}
