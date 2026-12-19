// A small, made-up run for tests: three modules in three waves, a long wait between stages, ending green.
import type { EventType, PayloadOf, RunEvent } from "@submigrate/schemas";

export const SAMPLE_RUN_ID = "toy-py-go-20260101-000000";
export const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

/** Second offset → ISO timestamp. */
export const at = (sec: number): string => new Date(T0 + sec * 1000).toISOString();

export const FINAL_TOTALS = {
  savant: { calls: 3, promptTokens: 30000, cachedTokens: 24000, completionTokens: 900, reasoningTokens: 400, costUsd: 0.84, warmPromptTokens: 20000, warmCachedTokens: 19000 },
  workers: { calls: 2, inputTokens: 5000, outputTokens: 800, costUsd: 0.01 },
  tests: { passed: 12, failed: 0, total: 12 },
  parity: { matched: 10, total: 10 },
  fixtures: { passed: 30, total: 30 },
  speedupX: 2.5,
};

export function sampleEvents(): RunEvent[] {
  let seq = 0;
  const ev = <T extends EventType>(type: T, sec: number, payload: PayloadOf<T>): RunEvent =>
    ({ v: 1, seq: ++seq, ts: at(sec), runId: SAMPLE_RUN_ID, type, payload }) as RunEvent;
  const mods = [
    { id: "lexer", title: "Lexer", wave: 0, dependsOn: [], targetPath: "lexer.go" },
    { id: "parser", title: "Parser", wave: 1, dependsOn: ["lexer"], targetPath: "parser.go" },
    { id: "api", title: "Public API", wave: 2, dependsOn: ["parser"], targetPath: "api.go" },
  ];
  return [
    ev("run_started", 0, { input: "https://github.com/acme/toy.py", target: "go", worker: "savant-low" }),
    ev("stage_started", 0, { stage: "pack" }),
    ev("log", 1, { level: "info", message: "packed 12,000 est. tokens" }),
    ev("stage_finished", 2, { stage: "pack", status: "done", durationMs: 2000 }),
    ev("stage_started", 3, { stage: "lift" }),
    ev("savant_call", 40, { n: 1, purpose: "lift", effort: "high", promptTokens: 10000, cachedTokens: 0, completionTokens: 300, reasoningTokens: 100, costUsd: 0.5, ttftMs: 900, durationMs: 37000, cacheHitPct: 0 }),
    ev("ir_lifted", 60, { modules: mods, waves: 3, features: 9, darkCode: 0, vectors: 10, toolchain: { language: "go", preset: "go", buildCmd: "go build ./...", testCmd: "go test ./..." } }),
    ev("stage_finished", 61, { stage: "lift", status: "done", durationMs: 58000 }),
    ev("stage_started", 4000, { stage: "red" }),
    ev("red_baseline", 4010, { passed: 0, failed: 12, total: 12 }),
    ev("stage_finished", 4011, { stage: "red", status: "done", durationMs: 11000 }),
    ev("stage_started", 4020, { stage: "lower" }),
    ev("wave_started", 4020, { wave: 0, modules: ["lexer"] }),
    ev("module_status", 4021, { moduleId: "lexer", status: "coding", attempt: 1 }),
    ev("test_progress", 4050, { phase: "wave", wave: 0, passed: 4, failed: 8, total: 12, byModule: { lexer: { passed: 4, total: 4 }, parser: { passed: 0, total: 5 }, api: { passed: 0, total: 3 } } }),
    ev("module_status", 4051, { moduleId: "lexer", status: "green", attempt: 1 }),
    ev("wave_started", 4052, { wave: 1, modules: ["parser"] }),
    ev("module_status", 4060, { moduleId: "parser", status: "healing", attempt: 2, note: "comparator is left-associative" }),
    ev("test_progress", 4090, { phase: "wave", wave: 1, passed: 8, failed: 4, total: 12, byModule: { lexer: { passed: 4, total: 4 }, parser: { passed: 4, total: 5 }, api: { passed: 0, total: 3 } } }),
    ev("module_status", 4091, { moduleId: "parser", status: "green", attempt: 2 }),
    ev("wave_started", 4092, { wave: 2, modules: ["api"] }),
    ev("module_status", 4093, { moduleId: "api", status: "coding", attempt: 1 }),
    ev("test_progress", 4120, { phase: "wave", wave: 2, passed: 12, failed: 0, total: 12, byModule: { lexer: { passed: 4, total: 4 }, parser: { passed: 5, total: 5 }, api: { passed: 3, total: 3 } } }),
    ev("module_status", 4121, { moduleId: "api", status: "green", attempt: 1 }),
    ev("stage_finished", 4122, { stage: "lower", status: "done", durationMs: 102000 }),
    ev("stage_started", 4200, { stage: "verify" }),
    ev("equivalence_result", 4205, { round: 0, vectors: 10, matched: 10, parityPct: 100, sourceMs: 50, targetMs: 20, speedupX: 2.5 }),
    ev("totals", 4206, FINAL_TOTALS),
    ev("stage_finished", 4207, { stage: "verify", status: "done", durationMs: 7000 }),
  ];
}

/** A long run of plain log events (one feed line each), one per second. */
export function logEvents(count: number, startSeq = 1): RunEvent[] {
  return Array.from({ length: count }, (_, i) => ({
    v: 1,
    seq: startSeq + i,
    ts: at(i),
    runId: SAMPLE_RUN_ID,
    type: "log",
    payload: { level: "info", message: "line " + (startSeq + i) },
  })) as RunEvent[];
}
