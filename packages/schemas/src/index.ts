// SubMigrate shared contracts (SPEC §8). Depends only on zod — must also run in the browser.
import { z } from "zod";

const int = () => z.number().int().nonnegative();

// ───────────────────────── basics ─────────────────────────
export const StageName = z.enum(["pack", "lift", "red", "lower", "verify"]);
export type StageName = z.infer<typeof StageName>;
export const STAGES: readonly StageName[] = ["pack", "lift", "red", "lower", "verify"];

export const StageStatus = z.enum(["pending", "running", "done", "failed", "skipped"]);
export type StageStatus = z.infer<typeof StageStatus>;

export const ModuleStatus = z.enum(["pending", "coding", "oracle", "healing", "escalated", "green", "failed", "reverted"]);
export type ModuleStatus = z.infer<typeof ModuleStatus>;

export const SavantEffort = z.enum(["low", "high", "max"]);
export type SavantEffort = z.infer<typeof SavantEffort>;

export const ClaudeEffort = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type ClaudeEffort = z.infer<typeof ClaudeEffort>;

export const WorkerSpec = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("claude"), model: z.string(), effort: ClaudeEffort }),
  z.object({ kind: z.literal("openai"), model: z.string(), baseURL: z.string().optional() }),
  z.object({ kind: z.literal("gemini"), model: z.string() }),
  z.object({ kind: z.literal("savant-low") }),
  /** Savant with the warm packed archive: one call per attempt returns the whole module file (no tool loop). */
  z.object({ kind: z.literal("savant") }),
]);
export type WorkerSpec = z.infer<typeof WorkerSpec>;

// ───────────────────────── totals ─────────────────────────
export const SavantTotals = z.object({
  calls: int(),
  promptTokens: int(),
  cachedTokens: int(),
  completionTokens: int(),
  reasoningTokens: int(),
  costUsd: z.number(),
  warmPromptTokens: int(),
  warmCachedTokens: int(),
});
export type SavantTotals = z.infer<typeof SavantTotals>;

export const WorkerTotals = z.object({
  calls: int(),
  inputTokens: int(),
  outputTokens: int(),
  costUsd: z.number().nullable(),
});
export type WorkerTotals = z.infer<typeof WorkerTotals>;

export const TestCounts = z.object({ passed: int(), failed: int(), total: int() });
export type TestCounts = z.infer<typeof TestCounts>;

export const Totals = z.object({
  savant: SavantTotals,
  workers: WorkerTotals,
  tests: TestCounts.optional(),
  parity: z.object({ matched: int(), total: int() }).optional(),
  /** Cases from the original project's data-driven test fixtures, run against the migrated code. */
  fixtures: z.object({ passed: int(), total: int() }).optional(),
  speedupX: z.number().optional(),
});
export type Totals = z.infer<typeof Totals>;

export function emptyTotals(): Totals {
  return {
    savant: { calls: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, reasoningTokens: 0, costUsd: 0, warmPromptTokens: 0, warmCachedTokens: 0 },
    workers: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
  };
}

// ───────────────────────── run state (run.json) ─────────────────────────
export const StageState = z.object({
  status: StageStatus,
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});
export type StageState = z.infer<typeof StageState>;

export const ModuleState = z.object({ status: ModuleStatus, wave: int(), attempts: int(), escalations: int() });
export type ModuleState = z.infer<typeof ModuleState>;

export const RunInput = z.object({
  kind: z.enum(["path", "url"]),
  value: z.string(),
  sourceDir: z.string(),
  headSha: z.string(),
});
export type RunInput = z.infer<typeof RunInput>;

export const RunState = z.object({
  schemaVersion: z.literal(1),
  runId: z.string(),
  fixture: z.boolean().optional(),
  createdAt: z.string(),
  input: RunInput,
  sourceLanguage: z.string(),
  target: z.object({ language: z.string(), framework: z.string().optional() }),
  workerLabel: z.string(),
  cacheKey: z.string().optional(),
  stages: z.object({ pack: StageState, lift: StageState, red: StageState, lower: StageState, verify: StageState }),
  modules: z.record(z.string(), ModuleState),
  totals: Totals,
  awaitingReview: z.boolean().optional(),
  calibration: z.object({ estTokens: int(), realPromptTokens: int() }).optional(),
});
export type RunState = z.infer<typeof RunState>;

export const RunSummary = RunState.pick({
  runId: true, createdAt: true, fixture: true, input: true, target: true, stages: true, totals: true, workerLabel: true,
});
export type RunSummary = z.infer<typeof RunSummary>;

// ───────────────────────── pack manifest ─────────────────────────
export const SectionId = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type SectionId = z.infer<typeof SectionId>;

export const PackSection = z.object({
  id: SectionId,
  title: z.string(),
  files: int(),
  bytes: int(),
  estTokens: int(),
  truncated: z.boolean(),
  note: z.string().optional(),
});
export type PackSection = z.infer<typeof PackSection>;

export const PackManifest = z.object({
  cacheKey: z.string(),
  prefixSha256: z.string(),
  bytes: int(),
  estTokens: int(),
  sections: z.array(PackSection),
  files: z.array(z.object({ section: z.union([z.literal(1), z.literal(2), z.literal(4)]), path: z.string(), bytes: int(), estTokens: int() })),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
  git: z.object({
    commitsIncluded: int(),
    commitsTotal: int(),
    newestIncluded: z.string().optional(),
    oldestIncluded: z.string().optional(),
  }),
  reference: z.array(z.object({ source: z.string(), files: int(), estTokens: int() })),
  overBudget: z.boolean(),
});
export type PackManifest = z.infer<typeof PackManifest>;

// ───────────────────────── toolchains ─────────────────────────
export const PresetId = z.enum(["go", "rust", "typescript", "python"]);
export type PresetId = z.infer<typeof PresetId>;

export const TestParserId = z.enum(["go-json", "cargo", "vitest-json", "pytest", "exit-code"]);
export type TestParserId = z.infer<typeof TestParserId>;

export const ToolchainSpec = z.object({
  language: z.string(),
  preset: PresetId.optional(),
  manifestFiles: z.record(z.string(), z.string()).default({}),
  setupCmds: z.array(z.string()).default([]),
  buildCmd: z.string(),
  testCmd: z.string(),
  testParser: TestParserId.default("exit-code"),
  stubBody: z.string(),
  oracleFile: z.string(),
  oracleCmd: z.string(),
});
export type ToolchainSpec = z.infer<typeof ToolchainSpec>;

export const SourceToolchain = z.object({
  language: z.string(),
  oracleFile: z.string(),
  oracleCmd: z.string(),
  env: z.record(z.string(), z.string()).optional(),
});
export type SourceToolchain = z.infer<typeof SourceToolchain>;

export const DetectedToolchain = z.object({ name: z.string(), version: z.string(), path: z.string() });
export type DetectedToolchain = z.infer<typeof DetectedToolchain>;

// ───────────────────────── feature IR ─────────────────────────
export const ModuleSpec = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/),
  title: z.string(),
  targetPath: z.string(),
  testPath: z.string(),
  testNamePrefix: z.string().min(1),
  sourceFiles: z.array(z.string()).default([]),
  dependsOn: z.array(z.string()).default([]),
  publicSignatures: z.array(z.string()).default([]),
  behavioralRules: z.array(z.string()).default([]),
  edgeCasesFromHumanTests: z.array(z.string()).default([]),
  gitHistoryHazards: z.array(z.string()).default([]),
  untestedDarkBehaviors: z.array(z.string()).default([]),
});
export type ModuleSpec = z.infer<typeof ModuleSpec>;

export const EquivalenceOperation = z.object({
  name: z.string(),
  description: z.string(),
  argsSchema: z.string(),
  sourceCall: z.string(),
  targetCall: z.string(),
});
export type EquivalenceOperation = z.infer<typeof EquivalenceOperation>;

export const EquivalenceContract = z.object({
  operations: z.array(EquivalenceOperation).min(1),
  errorCategories: z.array(z.string()).default([]),
  errorMapping: z.object({ source: z.string(), target: z.string() }),
  notes: z.array(z.string()).default([]),
});
export type EquivalenceContract = z.infer<typeof EquivalenceContract>;

export const Vector = z.object({
  id: z.string(),
  op: z.string(),
  args: z.array(z.unknown()),
  why: z.string(),
  ref: z.string().optional(),
});
export type Vector = z.infer<typeof Vector>;

export const FeatureIR = z.object({
  schemaVersion: z.literal(1).default(1),
  projectName: z.string(),
  summary: z.string(),
  sourceLanguage: z.string(),
  targetLanguage: z.string(),
  targetFramework: z.string().optional(),
  packageName: z.string(),
  sourceToolchain: SourceToolchain,
  targetToolchain: ToolchainSpec,
  features: z.array(z.object({ id: z.string(), title: z.string(), description: z.string(), evidence: z.array(z.string()).default([]) })).default([]),
  crossLanguageShiftNotes: z.array(z.string()).default([]),
  globalTypes: z.array(z.object({ name: z.string(), targetPath: z.string(), definition: z.string(), notes: z.string().optional() })).default([]),
  modules: z.array(ModuleSpec).min(1),
  darkCode: z.array(z.object({ description: z.string(), sourceRef: z.string(), coveredByModule: z.string().optional() })).default([]),
  equivalenceContract: EquivalenceContract,
  waves: z.array(z.array(z.string())).optional(),
});
export type FeatureIR = z.infer<typeof FeatureIR>;

/** What the LIFT call must return: the IR (without computed waves) plus vectors. */
export const LiftOutput = FeatureIR.omit({ waves: true }).extend({ vectors: z.array(Vector) });
export type LiftOutput = z.infer<typeof LiftOutput>;

// ───────────────────────── oracles & equivalence ─────────────────────────
export const OracleInput = z.object({ iterations: int(), vectors: z.array(Vector) });
export type OracleInput = z.infer<typeof OracleInput>;

export const OracleResult = z.object({
  id: z.string(),
  ok: z.boolean(),
  value: z.unknown().optional(),
  errorCategory: z.string().optional(),
  errorMessage: z.string().optional(),
});
export type OracleResult = z.infer<typeof OracleResult>;

export const OracleOutput = z.object({
  results: z.array(OracleResult),
  iterations: int(),
  elapsedMs: z.number().nonnegative(),
});
export type OracleOutput = z.infer<typeof OracleOutput>;

export const EquivalenceReport = z.object({
  runId: z.string(),
  pair: z.string(),
  vectors: int(),
  matched: int(),
  parityPct: z.number(),
  mismatches: z.array(z.object({ id: z.string(), input: Vector, source: OracleResult, target: OracleResult, diff: z.array(z.string()) })),
  timing: z.object({
    iterations: int(),
    sourceMs: z.number(),
    targetMs: z.number(),
    speedupX: z.number(),
    method: z.literal("in-process"),
  }),
  fixRounds: int(),
  savant: SavantTotals,
  cacheHitPctWarm: z.number(),
  generatedAt: z.string(),
});
export type EquivalenceReport = z.infer<typeof EquivalenceReport>;

// ───────────────────────── Savant calls ─────────────────────────
export const SavantPurpose = z.enum([
  "ping", "lift", "lift-repair", "red", "red-heal", "oracle", "chat", "worker", "fixtures", "fixture-fix", "escalation", "oracles", "oracle-heal", "mismatch-fix",
]);
export type SavantPurpose = z.infer<typeof SavantPurpose>;

export const SavantUsage = z.object({
  promptTokens: int(),
  cachedTokens: int(),
  completionTokens: int(),
  reasoningTokens: int(),
});
export type SavantUsage = z.infer<typeof SavantUsage>;

export const SavantCallRecord = z.object({
  n: int(),
  purpose: SavantPurpose,
  cacheKey: z.string(),
  effort: SavantEffort,
  maxTokens: int(),
  taskText: z.string(),
  responseText: z.string(),
  usage: SavantUsage.nullable(),
  costUsd: z.number(),
  ttftMs: z.number().nullable(),
  durationMs: z.number(),
  startedAt: z.string(),
  requestBytes: int(),
  error: z.string().optional(),
});
export type SavantCallRecord = z.infer<typeof SavantCallRecord>;

export const OracleAnswer = z.object({
  qid: z.string(),
  answer: z.string(),
  usage: SavantUsage.nullable(),
  costUsd: z.number(),
  ttftMs: z.number().nullable(),
  durationMs: z.number(),
});
export type OracleAnswer = z.infer<typeof OracleAnswer>;

// ───────────────────────── workers & tests ─────────────────────────
export const WorkOrder = z.object({
  moduleId: z.string(),
  wave: int(),
  text: z.string(),
  estTokens: int(),
  allowedWritePaths: z.array(z.string()),
});
export type WorkOrder = z.infer<typeof WorkOrder>;

export const ParsedTest = z.object({
  name: z.string(),
  status: z.enum(["pass", "fail", "skip"]),
  output: z.string().optional(),
});
export type ParsedTest = z.infer<typeof ParsedTest>;

/** Output of a test-runner parser (SPEC §11.4). */
export const ParsedTestRun = z.object({
  total: int(),
  passed: int(),
  failed: int(),
  skipped: int(),
  buildFailed: z.boolean(),
  tests: z.array(ParsedTest),
});
export type ParsedTestRun = z.infer<typeof ParsedTestRun>;

export const TestSummary = z.object({
  total: int(),
  passed: int(),
  failed: int(),
  byModule: z.record(z.string(), z.object({ passed: int(), total: int() })),
});
export type TestSummary = z.infer<typeof TestSummary>;

// ───────────────────────── events (SPEC §8.10) ─────────────────────────
export const BuildPhase = z.enum(["red", "wave", "heal", "verify", "final"]);
export type BuildPhase = z.infer<typeof BuildPhase>;

const P = {
  run_started: z.object({ input: z.string(), target: z.string(), worker: z.string() }),
  stage_started: z.object({ stage: StageName }),
  stage_finished: z.object({ stage: StageName, status: StageStatus, durationMs: z.number(), error: z.string().optional() }),
  context_packed: z.object({
    cacheKey: z.string(),
    estTokens: int(),
    bytes: int(),
    sections: z.array(z.object({ id: SectionId, title: z.string(), estTokens: int(), files: int() })),
  }),
  savant_call: z.object({
    n: int(),
    purpose: SavantPurpose,
    effort: SavantEffort,
    promptTokens: int(),
    cachedTokens: int(),
    completionTokens: int(),
    reasoningTokens: int(),
    costUsd: z.number(),
    ttftMs: z.number().nullable(),
    durationMs: z.number(),
    cacheHitPct: z.number(),
  }),
  ir_lifted: z.object({
    modules: z.array(z.object({ id: z.string(), title: z.string(), wave: int(), dependsOn: z.array(z.string()), targetPath: z.string() })),
    waves: int(),
    features: int(),
    darkCode: int(),
    vectors: int(),
    toolchain: z.object({ language: z.string(), preset: z.string().optional(), buildCmd: z.string(), testCmd: z.string() }),
  }),
  files_written: z.object({ by: z.enum(["savant", "worker"]), moduleId: z.string().optional(), paths: z.array(z.string()) }),
  build_result: z.object({
    phase: BuildPhase,
    wave: int().optional(),
    ok: z.boolean(),
    durationMs: z.number(),
    errorCount: int(),
    outputTail: z.string(),
  }),
  test_progress: z.object({
    phase: BuildPhase,
    wave: int().optional(),
    passed: int(),
    failed: int(),
    total: int(),
    byModule: z.record(z.string(), z.object({ passed: int(), total: int() })),
  }),
  red_baseline: TestCounts,
  wave_started: z.object({ wave: int(), modules: z.array(z.string()) }),
  module_status: z.object({ moduleId: z.string(), status: ModuleStatus, attempt: int(), note: z.string().optional() }),
  worker_note: z.object({ moduleId: z.string(), text: z.string().max(300) }),
  oracle_query: z.object({ qid: z.string(), asker: z.enum(["user", "worker"]), moduleId: z.string().optional(), question: z.string() }),
  oracle_answer: z.object({
    qid: z.string(),
    answer: z.string(),
    promptTokens: int(),
    cachedTokens: int(),
    costUsd: z.number(),
    ttftMs: z.number().nullable(),
    durationMs: z.number(),
  }),
  escalation: z.object({
    moduleId: z.string().optional(),
    reason: z.string(),
    filesChanged: z.array(z.string()),
    testAmendments: z.array(z.object({ file: z.string(), reason: z.string() })),
  }),
  equivalence_result: z.object({
    round: int(),
    vectors: int(),
    matched: int(),
    parityPct: z.number(),
    sourceMs: z.number(),
    targetMs: z.number(),
    speedupX: z.number(),
  }),
  totals: Totals,
  run_finished: z.object({ status: z.enum(["green", "partial", "failed"]), totals: Totals }),
  error: z.object({ stage: StageName.optional(), message: z.string() }),
  log: z.object({ level: z.enum(["info", "warn"]), message: z.string() }),
} as const;

export const EventPayloads = P;

function ev<T extends keyof typeof P>(type: T) {
  return z.object({
    v: z.literal(1),
    seq: z.number().int().positive(),
    ts: z.string(),
    runId: z.string(),
    type: z.literal(type),
    payload: P[type],
  });
}

export const RunEvent = z.discriminatedUnion("type", [
  ev("run_started"), ev("stage_started"), ev("stage_finished"), ev("context_packed"), ev("savant_call"),
  ev("ir_lifted"), ev("files_written"), ev("build_result"), ev("test_progress"), ev("red_baseline"),
  ev("wave_started"), ev("module_status"), ev("worker_note"), ev("oracle_query"), ev("oracle_answer"),
  ev("escalation"), ev("equivalence_result"), ev("totals"), ev("run_finished"), ev("error"), ev("log"),
]);
export type RunEvent = z.infer<typeof RunEvent>;
export type EventType = RunEvent["type"];
export type EventOf<T extends EventType> = Extract<RunEvent, { type: T }>;
export type PayloadOf<T extends EventType> = EventOf<T>["payload"];
/** What callers pass to EventBus.emit — the bus adds v, seq, ts, runId. */
export type EventInput = { [K in EventType]: { type: K; payload: PayloadOf<K> } }[EventType];
export const EVENT_TYPES = Object.keys(P) as EventType[];
