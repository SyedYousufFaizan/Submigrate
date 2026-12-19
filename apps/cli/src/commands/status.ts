import fs from "node:fs";
import type { Command } from "commander";
import pc from "picocolors";
import { latestRunId, type Run } from "@submigrate/core/run";
import { FeatureIR, STAGES, TestSummary } from "@submigrate/schemas";
import { formatInt, formatMs, formatTokens, formatUsd } from "@submigrate/schemas/view";
import { fail, getConfig, globals } from "../context";
import { exitWith, openRunOrExit } from "../exec";

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

interface ModuleRow {
  id: string;
  title: string;
  wave: number;
  status: string;
  tests?: { passed: number; total: number };
}

export interface IrSummary {
  projectName: string;
  sourceLanguage: string;
  targetLanguage: string;
  waves: number;
  vectors?: number;
  modules: { id: string; title: string; wave: number; dependsOn: string[] }[];
}

/** Read ir/feature_ir.json (and ir/vectors.json for the count). Undefined when lift has not produced it yet. */
async function readIr(run: Run): Promise<IrSummary | undefined> {
  const parsed = FeatureIR.safeParse(await readJson(run.path("ir", "feature_ir.json")));
  if (!parsed.success) return undefined;
  const ir = parsed.data;
  const waveOf = new Map<string, number>();
  (ir.waves ?? []).forEach((ids, i) => ids.forEach((id) => waveOf.set(id, i)));
  const summary: IrSummary = {
    projectName: ir.projectName,
    sourceLanguage: ir.sourceLanguage,
    targetLanguage: ir.targetLanguage,
    waves: ir.waves?.length ?? 0,
    modules: ir.modules.map((m) => ({ id: m.id, title: m.title, wave: waveOf.get(m.id) ?? run.state.modules[m.id]?.wave ?? 0, dependsOn: [...m.dependsOn] })),
  };
  const vectors = await readJson(run.path("ir", "vectors.json"));
  if (Array.isArray(vectors)) summary.vectors = vectors.length;
  else if (vectors && typeof vectors === "object" && Array.isArray((vectors as { vectors?: unknown }).vectors)) summary.vectors = (vectors as { vectors: unknown[] }).vectors.length;
  return summary;
}

async function readRed(run: Run): Promise<TestSummary | undefined> {
  const raw = await readJson(run.path("reports", "red.json"));
  const direct = TestSummary.safeParse(raw);
  if (direct.success) return direct.data;
  if (raw && typeof raw === "object") {
    const nested = TestSummary.safeParse((raw as { summary?: unknown }).summary ?? (raw as { tests?: unknown }).tests);
    if (nested.success) return nested.data;
  }
  return undefined;
}

function moduleRows(run: Run, ir: IrSummary | undefined, red: TestSummary | undefined): ModuleRow[] {
  const rows: ModuleRow[] = [];
  const seen = new Set<string>();
  const add = (id: string, title: string, wave: number): void => {
    seen.add(id);
    const row: ModuleRow = { id, title, wave, status: run.state.modules[id]?.status ?? "pending" };
    const t = red?.byModule[id];
    if (t) row.tests = t;
    rows.push(row);
  };
  for (const m of ir?.modules ?? []) add(m.id, m.title, m.wave);
  for (const [id, m] of Object.entries(run.state.modules)) if (!seen.has(id)) add(id, id, m.wave);
  return rows.sort((a, b) => a.wave - b.wave || a.id.localeCompare(b.id));
}

/** Aligned columns. `paint` colours a cell after it has been padded, so alignment is not thrown off by escape codes. */
function table(head: string[], rows: string[][], right: number[] = [], paint?: (col: number, cell: string) => string): string[] {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (cells: string[], p?: (col: number, cell: string) => string): string => {
    const padded = cells.map((c, i) => (right.includes(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!)));
    const last = padded.length - 1;
    padded[last] = padded[last]!.trimEnd();
    return (p ? padded.map((c, i) => p(i, c)) : padded).join("  ").trimEnd();
  };
  return [pc.bold(fmt(head)), ...rows.map((r) => fmt(r, paint))];
}

function stageDuration(s: { startedAt?: string; finishedAt?: string }): string {
  if (!s.startedAt || !s.finishedAt) return "";
  const ms = Date.parse(s.finishedAt) - Date.parse(s.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? formatMs(ms) : "";
}

const paintStatus = (s: string): string =>
  s === "done" || s === "green" ? pc.green(s) : s === "failed" || s === "reverted" ? pc.red(s) : s === "running" ? pc.cyan(s) : pc.dim(s);

export function register(program: Command): void {
  program
    .command("status")
    .description("Show a run's stages, modules and totals (latest run if omitted)")
    .argument("[runId]", "run id (default: the newest run)")
    .action(async (runIdArg: string | undefined, _opts: unknown, cmd: Command) => {
      const g = globals(cmd);
      let runId = runIdArg;
      if (runId === undefined) {
        try {
          runId = await latestRunId(getConfig(cmd));
        } catch (err) {
          return exitWith(err);
        }
        if (runId === undefined) return fail("no runs found (start one with: submigrate run <repo> --to <lang>)", 3);
      }
      const run = await openRunOrExit(cmd, runId);
      const st = run.state;
      const [ir, red] = await Promise.all([readIr(run), readRed(run)]);

      if (g.json) {
        console.log(JSON.stringify({ state: st, ir: ir ?? null, red: red ?? null }, null, 2));
        return;
      }

      const lines: string[] = [];
      lines.push(pc.bold("run      ") + st.runId + (st.awaitingReview ? pc.yellow("  (waiting for your IR review: edit it, then submigrate resume " + st.runId + ")") : ""));
      lines.push("input    " + st.input.value + " → " + st.target.language + (st.target.framework ? " (" + st.target.framework + ")" : ""));
      lines.push("worker   " + st.workerLabel);
      if (ir) lines.push("project  " + ir.projectName + " · " + ir.sourceLanguage + " → " + ir.targetLanguage + " · " + ir.modules.length + " modules · " + ir.waves + " waves" + (ir.vectors !== undefined ? " · " + ir.vectors + " vectors" : ""));
      lines.push("");
      const stageRows = STAGES.map((s) => {
        const x = st.stages[s];
        return [s, x.status, stageDuration(x), x.error ?? ""];
      });
      lines.push(...table(["stage", "status", "time", "error"], stageRows, [], (col, cell) => (col === 1 ? paintStatus(cell.trim()) + cell.slice(cell.trimEnd().length) : cell)));
      const rows = moduleRows(run, ir, red);
      const out = [...lines];
      if (rows.length > 0) {
        out.push("");
        out.push(
          ...table(
            ["module", "wave", "status", "tests"],
            rows.map((r) => [r.id, String(r.wave), r.status, r.tests ? r.tests.passed + "/" + r.tests.total : "-"]),
            [1],
            (col, cell) => (col === 2 ? paintStatus(cell.trim()) + cell.slice(cell.trimEnd().length) : cell),
          ),
        );
      }
      if (red) out.push("", "tests    " + red.passed + "/" + red.total + " passing");
      const sv = st.totals.savant;
      const warm = sv.warmPromptTokens > 0 ? ((sv.warmCachedTokens / sv.warmPromptTokens) * 100).toFixed(1) + "%" : "n/a";
      out.push("");
      out.push(
        "Savant   " + formatInt(sv.calls) + " calls · prompt " + formatTokens(sv.promptTokens) + " tok · cached " + formatTokens(sv.cachedTokens) + " tok · " + formatUsd(sv.costUsd) + " · warm cache hit " + warm,
      );
      const w = st.totals.workers;
      out.push("workers  " + formatInt(w.calls) + " calls · " + formatTokens(w.inputTokens) + " in / " + formatTokens(w.outputTokens) + " out · " + (w.costUsd === null ? "cost unknown" : formatUsd(w.costUsd)));
      console.log(out.join("\n"));
    });
}
