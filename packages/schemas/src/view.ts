// SubMigrate view model (SPEC §17.3). Pure and browser-safe: imports only from "./index".
// Both the CLI live renderer and the Studio fold RunEvents through reduce() so their numbers always agree.
import { STAGES, emptyTotals } from "./index";
import type {
  BuildPhase,
  ModuleStatus,
  PayloadOf,
  RunEvent,
  StageName,
  StageStatus,
  TestCounts,
  Totals,
} from "./index";

export interface ViewStage {
  status: StageStatus;
  durationMs?: number;
  error?: string;
}

export interface ViewContext {
  cacheKey: string;
  estTokens: number;
  bytes: number;
  sections: { id: number; title: string; estTokens: number; files: number }[];
  /** promptTokens of the first real (non-ping) Savant call. */
  realPromptTokens?: number;
}

export interface ViewModule {
  id: string;
  title: string;
  wave: number;
  dependsOn: string[];
  targetPath: string;
  status: ModuleStatus;
  attempt: number;
  tests?: { passed: number; total: number };
  note?: string;
}

export interface ViewOracleEntry {
  qid: string;
  asker: "user" | "worker";
  moduleId?: string;
  question: string;
  answer?: string;
  promptTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  ttftMs?: number | null;
  durationMs?: number;
  askedAt: string;
  answeredAt?: string;
}

export type TerminalLevel = "info" | "warn" | "error";

export interface TerminalEntry {
  seq: number;
  ts: string;
  level: TerminalLevel;
  text: string;
}

export interface ViewState {
  runId?: string;
  fixture: boolean;
  stages: Record<StageName, ViewStage>;
  context?: ViewContext;
  modules: Record<string, ViewModule>;
  waveCount: number;
  toolchain?: PayloadOf<"ir_lifted">["toolchain"];
  vectors?: number;
  redBaseline?: TestCounts;
  tests?: TestCounts & { phase: BuildPhase };
  oracle: ViewOracleEntry[];
  savantCalls: PayloadOf<"savant_call">[];
  equivalence?: PayloadOf<"equivalence_result">;
  escalations: PayloadOf<"escalation">[];
  lastBuild?: PayloadOf<"build_result">;
  terminal: TerminalEntry[];
  totals: Totals;
  finished?: "green" | "partial" | "failed";
  lastSeq: number;
}

/** Max lines kept in ViewState.terminal (oldest dropped). */
export const TERMINAL_CAP = 400;

export function initialView(init: { runId?: string; fixture?: boolean } = {}): ViewState {
  const stages = {} as Record<StageName, ViewStage>;
  for (const st of STAGES) stages[st] = { status: "pending" };
  const s: ViewState = {
    fixture: init.fixture ?? false,
    stages,
    modules: {},
    waveCount: 0,
    oracle: [],
    savantCalls: [],
    escalations: [],
    terminal: [],
    totals: emptyTotals(),
    lastSeq: 0,
  };
  if (init.runId !== undefined) s.runId = init.runId;
  return s;
}

function blankModule(id: string): ViewModule {
  return { id, title: id, wave: 0, dependsOn: [], targetPath: "", status: "pending", attempt: 0 };
}

function levelOf(e: RunEvent): TerminalLevel {
  switch (e.type) {
    case "error":
      return "error";
    case "log":
      return e.payload.level;
    case "build_result":
      return e.payload.ok ? "info" : "error";
    case "stage_finished":
      return e.payload.status === "failed" ? "error" : "info";
    case "module_status":
      return e.payload.status === "failed" || e.payload.status === "reverted" ? "error" : e.payload.status === "escalated" ? "warn" : "info";
    case "escalation":
      return "warn";
    case "run_finished":
      return e.payload.status === "green" ? "info" : e.payload.status === "partial" ? "warn" : "error";
    default:
      return "info";
  }
}

/** Fold one event into the view. Returns a new top-level object; events with seq <= lastSeq are ignored. */
export function reduce(s: ViewState, e: RunEvent): ViewState {
  if (e.seq <= s.lastSeq) return s;
  const line = terminalLine(e, s);
  const n: ViewState = { ...s, lastSeq: e.seq };
  if (n.runId === undefined) n.runId = e.runId;
  if (line !== null) {
    const terminal = [...s.terminal, { seq: e.seq, ts: e.ts, level: levelOf(e), text: line }];
    n.terminal = terminal.length > TERMINAL_CAP ? terminal.slice(terminal.length - TERMINAL_CAP) : terminal;
  }

  switch (e.type) {
    case "run_started":
      break;
    case "stage_started":
      n.stages = { ...s.stages, [e.payload.stage]: { status: "running" } };
      break;
    case "stage_finished": {
      const st: ViewStage = { status: e.payload.status, durationMs: e.payload.durationMs };
      if (e.payload.error !== undefined) st.error = e.payload.error;
      n.stages = { ...s.stages, [e.payload.stage]: st };
      break;
    }
    case "context_packed": {
      const ctx: ViewContext = {
        cacheKey: e.payload.cacheKey,
        estTokens: e.payload.estTokens,
        bytes: e.payload.bytes,
        sections: e.payload.sections.map((x) => ({ ...x })),
      };
      const real = firstRealCall(s.savantCalls);
      if (real) ctx.realPromptTokens = real.promptTokens;
      n.context = ctx;
      break;
    }
    case "savant_call": {
      n.savantCalls = [...s.savantCalls, e.payload];
      if (s.context && s.context.realPromptTokens === undefined && isRealCall(e.payload)) {
        n.context = { ...s.context, realPromptTokens: e.payload.promptTokens };
      }
      break;
    }
    case "ir_lifted": {
      const modules: Record<string, ViewModule> = { ...s.modules };
      for (const m of e.payload.modules) {
        const prev = s.modules[m.id];
        const mod: ViewModule = {
          id: m.id,
          title: m.title,
          wave: m.wave,
          dependsOn: [...m.dependsOn],
          targetPath: m.targetPath,
          status: prev?.status ?? "pending",
          attempt: prev?.attempt ?? 0,
        };
        if (prev?.tests) mod.tests = prev.tests;
        if (prev?.note !== undefined) mod.note = prev.note;
        modules[m.id] = mod;
      }
      n.modules = modules;
      n.waveCount = Math.max(s.waveCount, e.payload.waves);
      n.toolchain = { ...e.payload.toolchain };
      n.vectors = e.payload.vectors;
      break;
    }
    case "files_written":
      break;
    case "build_result":
      n.lastBuild = e.payload;
      break;
    case "test_progress": {
      const p = e.payload;
      n.tests = { passed: p.passed, failed: p.failed, total: p.total, phase: p.phase };
      const modules: Record<string, ViewModule> = { ...s.modules };
      for (const [id, t] of Object.entries(p.byModule)) {
        const prev = modules[id];
        if (!prev) continue; // "other" bucket or unknown module: counted in totals only
        modules[id] = { ...prev, tests: { passed: t.passed, total: t.total } };
      }
      n.modules = modules;
      break;
    }
    case "red_baseline":
      n.redBaseline = { ...e.payload };
      break;
    case "wave_started":
      n.waveCount = Math.max(s.waveCount, e.payload.wave + 1);
      break;
    case "module_status": {
      const p = e.payload;
      const prev = s.modules[p.moduleId] ?? blankModule(p.moduleId);
      const mod: ViewModule = { ...prev, status: p.status, attempt: p.attempt };
      if (p.note !== undefined) mod.note = p.note;
      n.modules = { ...s.modules, [p.moduleId]: mod };
      break;
    }
    case "worker_note": {
      const prev = s.modules[e.payload.moduleId];
      if (prev) n.modules = { ...s.modules, [e.payload.moduleId]: { ...prev, note: e.payload.text } };
      break;
    }
    case "oracle_query": {
      const p = e.payload;
      const entry: ViewOracleEntry = { qid: p.qid, asker: p.asker, question: p.question, askedAt: e.ts };
      if (p.moduleId !== undefined) entry.moduleId = p.moduleId;
      n.oracle = [...s.oracle, entry];
      break;
    }
    case "oracle_answer": {
      const p = e.payload;
      const answered = {
        answer: p.answer,
        promptTokens: p.promptTokens,
        cachedTokens: p.cachedTokens,
        costUsd: p.costUsd,
        ttftMs: p.ttftMs,
        durationMs: p.durationMs,
        answeredAt: e.ts,
      };
      const idx = s.oracle.findIndex((o) => o.qid === p.qid);
      if (idx >= 0) {
        n.oracle = s.oracle.map((o, i) => (i === idx ? { ...o, ...answered } : o));
      } else {
        n.oracle = [...s.oracle, { qid: p.qid, asker: "user", question: "", askedAt: e.ts, ...answered }];
      }
      break;
    }
    case "escalation":
      n.escalations = [...s.escalations, e.payload];
      break;
    case "equivalence_result":
      n.equivalence = e.payload;
      break;
    case "totals":
      n.totals = e.payload;
      break;
    case "run_finished":
      n.totals = e.payload.totals;
      n.finished = e.payload.status;
      break;
    case "error":
      break;
    case "log":
      if (/^FIXTURE\b/.test(e.payload.message)) n.fixture = true;
      break;
    default: {
      const never: never = e;
      return never;
    }
  }
  return n;
}

export function reduceAll(events: RunEvent[], init?: { runId?: string; fixture?: boolean }): ViewState {
  let s = initialView(init);
  for (const e of events) s = reduce(s, e);
  return s;
}

// ───────────────────────── KPIs (SPEC §17.2) ─────────────────────────

export interface Kpis {
  contextTokens: { value: number; estimated: boolean } | null;
  cacheHitWarmPct: number | null;
  tests: { passed: number; total: number } | null;
  parity: { matched: number; total: number; pct: number } | null;
  speedupX: number | null;
  savantCostUsd: number;
  workerCostUsd: number | null;
}

function isRealCall(c: PayloadOf<"savant_call">): boolean {
  return c.purpose !== "ping" && c.promptTokens > 0;
}

function firstRealCall(calls: PayloadOf<"savant_call">[]): PayloadOf<"savant_call"> | undefined {
  return calls.find(isRealCall);
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

export function kpis(s: ViewState): Kpis {
  const real = firstRealCall(s.savantCalls);
  const contextTokens = real
    ? { value: real.promptTokens, estimated: false }
    : s.context
      ? { value: s.context.estTokens, estimated: true }
      : null;
  const sv = s.totals.savant;
  const cacheHitWarmPct = sv.warmPromptTokens > 0 ? round1((sv.warmCachedTokens / sv.warmPromptTokens) * 100) : null;
  const tests = s.tests ? { passed: s.tests.passed, total: s.tests.total } : null;
  let parity: Kpis["parity"] = null;
  if (s.equivalence) {
    parity = { matched: s.equivalence.matched, total: s.equivalence.vectors, pct: s.equivalence.parityPct };
  } else if (s.totals.parity) {
    const { matched, total } = s.totals.parity;
    parity = { matched, total, pct: total > 0 ? round1((matched / total) * 100) : 0 };
  }
  const speedupX = s.equivalence?.speedupX ?? s.totals.speedupX ?? null;
  return {
    contextTokens,
    cacheHitWarmPct,
    tests,
    parity,
    speedupX,
    savantCostUsd: sv.costUsd,
    workerCostUsd: s.totals.workers.costUsd,
  };
}

// ───────────────────────── formatting ─────────────────────────

/** 2_310_000 → "2.31M", 48_200 → "48.2K", 812 → "812". */
export function formatTokens(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000 || Number((a / 1000).toFixed(1)) >= 1000) return (n / 1_000_000).toFixed(2) + "M";
  if (a >= 1000) return (n / 1000).toFixed(1) + "K";
  return String(Math.round(n));
}

/** 0.6123 → "$0.61". */
export function formatUsd(n: number): string {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toFixed(2);
}

/** 2287114 → "2,287,114". */
export function formatInt(n: number): string {
  const sign = n < 0 ? "-" : "";
  return sign + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 812 → "812 ms", 9200 → "9.2 s", 148000 → "148 s". */
export function formatMs(ms: number): string {
  if (ms < 1000) return Math.round(ms) + " ms";
  const sec = ms / 1000;
  return (sec < 10 ? sec.toFixed(1) : String(Math.round(sec))) + " s";
}

function pct1(part: number, whole: number): string {
  return whole > 0 ? ((part / whole) * 100).toFixed(1) + "%" : "0%";
}

function clip(text: string, max: number): string {
  const first = text.replace(/\s+/g, " ").trim();
  return first.length > max ? first.slice(0, max - 1).trimEnd() + "…" : first;
}

const LABEL_W = 8;
const label = (l: string): string => "▸ " + l.padEnd(LABEL_W);

/**
 * Human one-liner for an event (SPEC §15 live renderer format), or null when the event
 * is not worth a line (totals, plain "coding" transitions, stage starts …).
 * `s` (the state before the event) is optional and only adds names, e.g. the target language.
 */
export function terminalLine(e: RunEvent, s?: ViewState): string | null {
  switch (e.type) {
    case "run_started":
      return label("RUN") + e.payload.input + " → " + e.payload.target + " · worker " + e.payload.worker;
    case "stage_started":
      return null;
    case "stage_finished": {
      const p = e.payload;
      if (p.status === "failed") return "✗ " + p.stage.toUpperCase() + " failed" + (p.error ? ": " + p.error : "") + " · " + formatMs(p.durationMs);
      if (p.status === "skipped") return "  " + p.stage + " skipped";
      return null;
    }
    case "context_packed": {
      const p = e.payload;
      const files = p.sections.reduce((a, x) => a + x.files, 0);
      return label("PACK") + formatTokens(p.estTokens) + " tok est · " + formatInt(files) + " files · key " + p.cacheKey;
    }
    case "savant_call": {
      const p = e.payload;
      if (p.purpose === "oracle" || p.purpose === "chat") return null; // oracle_answer carries the line
      const cold = p.cachedTokens === 0 && p.promptTokens > 0;
      const cache = cold ? "(cold) " + formatInt(p.promptTokens) + " tok · 0% cached" : p.cacheHitPct.toFixed(1) + "% cached";
      const tail = cache + " · " + formatUsd(p.costUsd) + " · " + formatMs(p.durationMs);
      if (p.purpose === "lift" || p.purpose === "lift-repair") return label("LIFT") + "Savant " + (p.purpose === "lift-repair" ? "repair " : "") + tail;
      if (p.purpose === "ping") return "  Savant ping · " + formatMs(p.durationMs);
      return "  ⇠ Savant " + p.purpose + " " + tail;
    }
    case "ir_lifted": {
      const p = e.payload;
      const tc = p.toolchain.preset ? p.toolchain.preset + " preset" : p.toolchain.language + " (custom toolchain)";
      return " ".repeat(LABEL_W + 2) + "→ " + p.modules.length + " modules · " + p.waves + " waves · " + p.vectors + " vectors · " + tc;
    }
    case "files_written": {
      const p = e.payload;
      const who = p.by === "savant" ? "Savant" : p.moduleId ?? "worker";
      const shown = p.paths.slice(0, 3).join(", ") + (p.paths.length > 3 ? " +" + (p.paths.length - 3) : "");
      return "  ✎ " + who + " wrote " + p.paths.length + (p.paths.length === 1 ? " file: " : " files: ") + shown;
    }
    case "build_result": {
      const p = e.payload;
      const where = p.phase === "wave" ? "wave" + (p.wave !== undefined ? " " + p.wave : "") : p.phase + (p.wave !== undefined ? " wave " + p.wave : "");
      if (p.ok) return p.phase === "red" ? null : "  build " + where + " ok · " + formatMs(p.durationMs);
      const first = p.outputTail.split("\n").find((l) => l.trim() !== "" && !l.startsWith("#"));
      return "  ✗ build " + where + " failed · " + p.errorCount + (p.errorCount === 1 ? " error" : " errors") + (first ? " · " + clip(first, 90) : "");
    }
    case "test_progress": {
      const p = e.payload;
      const green = p.total > 0 && p.passed === p.total;
      const where = p.phase === "wave" && p.wave !== undefined ? "wave " + p.wave : p.phase;
      return label("TESTS") + p.passed + "/" + p.total + (green ? " GREEN" : "") + " (" + where + ")";
    }
    case "red_baseline":
      return label("RED") + "build ok · " + e.payload.passed + "/" + e.payload.total + " tests passing";
    case "wave_started":
      return label("WAVE " + e.payload.wave) + e.payload.modules.join(", ");
    case "module_status": {
      const p = e.payload;
      const note = p.note ? " — " + clip(p.note, 80) : "";
      switch (p.status) {
        case "pending":
          return null;
        case "coding":
          return p.attempt > 1 ? "  ↻ " + p.moduleId + " coding (attempt " + p.attempt + ")" + note : null;
        case "oracle":
          return "  … " + p.moduleId + " waiting on Savant" + note;
        case "healing":
          return "  ↻ " + p.moduleId + " healing (attempt " + p.attempt + ")" + note;
        case "escalated":
          return "  ⚑ " + p.moduleId + " escalated to Savant" + note;
        case "green":
          return "  ✓ " + p.moduleId + " green" + note;
        case "failed":
          return "  ✗ " + p.moduleId + " failed" + note;
        case "reverted":
          return "  ✗ " + p.moduleId + " reverted to stub" + note;
      }
      return null;
    }
    case "worker_note":
      return "  · " + e.payload.moduleId + ": " + clip(e.payload.text, 120);
    case "oracle_query": {
      const p = e.payload;
      const who = p.asker === "user" ? "you ask" : (p.moduleId ?? "worker") + " asks";
      return "  ⇢ " + who + ' Savant: "' + clip(p.question, 110) + '"';
    }
    case "oracle_answer": {
      const p = e.payload;
      return "  ⇠ Savant " + pct1(p.cachedTokens, p.promptTokens) + " cached · " + formatUsd(p.costUsd) + " · " + formatMs(p.durationMs) + ': "' + clip(p.answer, 90) + '"';
    }
    case "escalation": {
      const p = e.payload;
      const files = p.filesChanged.length + (p.filesChanged.length === 1 ? " file" : " files");
      const amend = p.testAmendments.length > 0 ? " · " + p.testAmendments.length + " test amendment(s)" : "";
      return "  ⚑ " + (p.moduleId ? "Savant fixed " + p.moduleId : "Savant fix") + " · " + files + amend + " · " + clip(p.reason, 90);
    }
    case "equivalence_result": {
      const p = e.payload;
      const target = s?.toolchain?.language ?? "target";
      const round = p.round > 0 ? " (round " + p.round + ")" : "";
      return (
        label("VERIFY") + p.matched + "/" + p.vectors + " parity" + round + " · source " + formatMs(p.sourceMs) + " vs " + target + " " +
        formatMs(p.targetMs) + " (in-process) · " + (p.speedupX >= 1 ? p.speedupX.toFixed(1) + "× faster" : (p.speedupX > 0 ? (1 / p.speedupX).toFixed(1) + "× slower" : "no timing"))
      );
    }
    case "totals":
      return null;
    case "run_finished": {
      const p = e.payload;
      const sv = p.totals.savant;
      const warm = sv.warmPromptTokens > 0 ? " · warm cache hit " + pct1(sv.warmCachedTokens, sv.warmPromptTokens) : "";
      const workers = p.totals.workers.costUsd !== null ? " · workers " + formatUsd(p.totals.workers.costUsd) : "";
      return label("DONE") + p.status.toUpperCase() + " · Savant " + formatUsd(sv.costUsd) + warm + workers;
    }
    case "error":
      return "✗ ERROR   " + (e.payload.stage ? "[" + e.payload.stage + "] " : "") + e.payload.message;
    case "log":
      return (e.payload.level === "warn" ? "  ⚠ " : "  ") + e.payload.message;
    default: {
      const never: never = e;
      return never;
    }
  }
}
