import { test, expect, describe } from "bun:test";
import {
  EquivalenceReport,
  FeatureIR,
  LiftOutput,
  OracleOutput,
  RunEvent,
  RunState,
  SavantCallRecord,
  ToolchainSpec,
  emptyTotals,
} from "../src/index";

const goToolchain = {
  language: "go",
  preset: "go",
  manifestFiles: { "go.mod": "module demo\n\ngo 1.22\n" },
  buildCmd: "go test -count=1 -run ^$ ./...",
  testCmd: "go test -count=1 -json ./...",
  testParser: "go-json",
  stubBody: 'panic("submigrate: not implemented")',
  oracleFile: "cmd/submigrate_oracle/main.go",
  oracleCmd: "go run ./cmd/submigrate_oracle",
};

const stage = { status: "done", startedAt: "2026-12-19T09:00:00.000Z", finishedAt: "2026-12-19T09:00:05.000Z" };
const runState = {
  schemaVersion: 1,
  runId: "demo-py-go-20261219-090000",
  createdAt: "2026-12-19T09:00:00.000Z",
  input: { kind: "path", value: "/tmp/demo", sourceDir: "/tmp/demo", headSha: "abc123" },
  sourceLanguage: "python",
  target: { language: "go" },
  workerLabel: "claude:claude-opus-5-5",
  stages: { pack: stage, lift: stage, red: { status: "running" }, lower: { status: "pending" }, verify: { status: "pending" } },
  modules: { lexer: { status: "coding", wave: 0, attempts: 1, escalations: 0 } },
  totals: emptyTotals(),
};

const irBase = {
  projectName: "demo",
  summary: "A tiny demo library.",
  sourceLanguage: "python",
  targetLanguage: "go",
  packageName: "demo",
  sourceToolchain: { language: "python", oracleFile: "submigrate_oracle_source.py", oracleCmd: "python3 submigrate_oracle_source.py" },
  targetToolchain: goToolchain,
  modules: [{ id: "lexer", title: "Lexer", targetPath: "lexer.go", testPath: "lexer_test.go", testNamePrefix: "TestLexer" }],
  equivalenceContract: {
    operations: [{ name: "search", description: "d", argsSchema: "a", sourceCall: "demo.search(*args)", targetCall: "demo.Search(args...)" }],
    errorMapping: { source: "exceptions → categories", target: "errors → categories" },
  },
};

const savantTotals = emptyTotals().savant;

const env = (type: string, payload: unknown, seq = 1) => ({ v: 1, seq, ts: "2026-12-19T09:00:00.000Z", runId: "r1", type, payload });

describe("schemas: valid samples parse, invalid samples are rejected", () => {
  test("RunState", () => {
    expect(RunState.safeParse(runState).success).toBe(true);
    expect(RunState.safeParse({ ...runState, schemaVersion: 2 }).success).toBe(false);
    expect(RunState.safeParse({ ...runState, stages: { ...runState.stages, verify: { status: "exploded" } } }).success).toBe(false);
  });

  test("FeatureIR (defaults filled in)", () => {
    const r = FeatureIR.safeParse(irBase);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.schemaVersion).toBe(1);
      expect(r.data.modules[0]!.dependsOn).toEqual([]);
      expect(r.data.targetToolchain.setupCmds).toEqual([]);
    }
    expect(FeatureIR.safeParse({ ...irBase, modules: [] }).success).toBe(false);
    expect(FeatureIR.safeParse({ ...irBase, modules: [{ ...irBase.modules[0], id: "Bad Id!" }] }).success).toBe(false);
  });

  test("LiftOutput", () => {
    const vectors = [{ id: "v01", op: "search", args: ["a", { a: 1 }], why: "basic" }];
    expect(LiftOutput.safeParse({ ...irBase, vectors }).success).toBe(true);
    expect(LiftOutput.safeParse(irBase).success).toBe(false); // vectors missing
  });

  test("ToolchainSpec", () => {
    const r = ToolchainSpec.safeParse({ language: "zig", buildCmd: "zig build", testCmd: "zig build test", stubBody: "unreachable", oracleFile: "oracle.zig", oracleCmd: "zig run oracle.zig" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.testParser).toBe("exit-code");
    expect(ToolchainSpec.safeParse(goToolchain).success).toBe(true);
    expect(ToolchainSpec.safeParse({ ...goToolchain, testParser: "junit" }).success).toBe(false);
  });

  test("RunEvent: savant_call and module_status", () => {
    const call = env("savant_call", {
      n: 1, purpose: "lift", effort: "high", promptTokens: 2_287_114, cachedTokens: 0, completionTokens: 41_830,
      reasoningTokens: 24_610, costUsd: 0.2496, ttftMs: 41_200, durationMs: 92_400, cacheHitPct: 0,
    });
    expect(RunEvent.safeParse(call).success).toBe(true);
    expect(RunEvent.safeParse({ ...call, payload: { ...call.payload as object, purpose: "telepathy" } }).success).toBe(false);

    const ms = env("module_status", { moduleId: "lexer", status: "oracle", attempt: 1 }, 2);
    expect(RunEvent.safeParse(ms).success).toBe(true);
    expect(RunEvent.safeParse({ ...ms, payload: { moduleId: "lexer", status: "done", attempt: 1 } }).success).toBe(false);
    expect(RunEvent.safeParse({ ...ms, seq: 0 }).success).toBe(false);
    expect(RunEvent.safeParse({ ...ms, type: "nope" }).success).toBe(false);
  });

  test("RunEvent: worker_note is capped at 300 chars", () => {
    expect(RunEvent.safeParse(env("worker_note", { moduleId: "m", text: "x".repeat(300) })).success).toBe(true);
    expect(RunEvent.safeParse(env("worker_note", { moduleId: "m", text: "x".repeat(301) })).success).toBe(false);
  });

  test("OracleOutput", () => {
    const ok = {
      results: [
        { id: "v01", ok: true, value: 42 },
        { id: "v02", ok: false, errorCategory: "parse", errorMessage: "Expecting: identifier" },
      ],
      iterations: 50,
      elapsedMs: 12.7,
    };
    expect(OracleOutput.safeParse(ok).success).toBe(true);
    expect(OracleOutput.safeParse({ ...ok, elapsedMs: -1 }).success).toBe(false);
    expect(OracleOutput.safeParse({ results: [{ id: "v01" }], iterations: 50, elapsedMs: 1 }).success).toBe(false);
  });

  test("EquivalenceReport", () => {
    const rep = {
      runId: "r1",
      pair: "python → go",
      vectors: 2,
      matched: 1,
      parityPct: 50,
      mismatches: [
        {
          id: "v02",
          input: { id: "v02", op: "search", args: ["foo[", {}], why: "parse error" },
          source: { id: "v02", ok: false, errorCategory: "parse" },
          target: { id: "v02", ok: true, value: null },
          diff: ["$.ok: false vs true"],
        },
      ],
      timing: { iterations: 50, sourceMs: 812, targetMs: 31, speedupX: 26.2, method: "in-process" },
      fixRounds: 1,
      savant: savantTotals,
      cacheHitPctWarm: 96.4,
      generatedAt: "2026-12-19T09:06:00.000Z",
    };
    expect(EquivalenceReport.safeParse(rep).success).toBe(true);
    expect(EquivalenceReport.safeParse({ ...rep, timing: { ...rep.timing, method: "wall-clock" } }).success).toBe(false);
  });

  test("SavantCallRecord", () => {
    const rec = {
      n: 3,
      purpose: "oracle",
      cacheKey: "submigrate-demo-go-a1b2c3d4e5f6",
      effort: "low",
      maxTokens: 8000,
      taskText: "Does any caller rely on Token.end being exclusive?",
      responseText: "Yes — parser.py:211 …",
      usage: { promptTokens: 2_284_014, cachedTokens: 2_210_925, completionTokens: 1240, reasoningTokens: 610 },
      costUsd: 0.03,
      ttftMs: 2300,
      durationMs: 9200,
      startedAt: "2026-12-19T09:02:37.000Z",
      requestBytes: 8_400_000,
    };
    expect(SavantCallRecord.safeParse(rec).success).toBe(true);
    expect(SavantCallRecord.safeParse({ ...rec, usage: null, ttftMs: null, error: "HTTP 500" }).success).toBe(true);
    expect(SavantCallRecord.safeParse({ ...rec, effort: "medium" }).success).toBe(false);
  });
});
