// Shared test helpers for the LOWER-stage tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FeatureIR } from "@submigrate/schemas";
import { loadConfig, type Config } from "../../src/config";
import { createRun, type Run } from "../../src/run";
import type { SavantCallRequest, SavantCallResult } from "../../src/providers/savant";

export async function tmpDir(prefix: string): Promise<string> {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}

export function testConfig(runsDir: string, limits: Partial<Config["limits"]> = {}): Config {
  const c = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant-low" });
  c.runsDir = runsDir;
  Object.assign(c.limits, limits);
  return c;
}

export const PREFIX_TEXT = "SUBMIGRATE ARCHIVE v1 · repo: demo @ abc · target: go\n=== SECTION 1 ===\n(none)\n=== END OF IMMUTABLE REPOSITORY ARCHIVE ===\n";
export const CACHE_KEY = "submigrate-demo-go-0123456789ab";

/** A run folder with a source repo, a packed prefix (pack/prefix.txt + manifest.json) and an IR. */
export async function makeRun(base: string, limits: Partial<Config["limits"]> = {}): Promise<Run> {
  const repo = path.join(base, "demo");
  await fs.promises.mkdir(path.join(repo, "lib"), { recursive: true });
  await fs.promises.writeFile(path.join(repo, "lib", "util.py"), "def add(a, b):\n    return a + b\n");
  const run = await createRun(testConfig(path.join(base, "runs"), limits), { input: repo, to: "go" });
  await fs.promises.mkdir(run.path("pack"), { recursive: true });
  await fs.promises.writeFile(run.path("pack", "prefix.txt"), PREFIX_TEXT);
  await fs.promises.writeFile(
    run.path("pack", "manifest.json"),
    JSON.stringify({
      cacheKey: CACHE_KEY,
      prefixSha256: "0".repeat(64),
      bytes: PREFIX_TEXT.length,
      estTokens: 1234,
      sections: [],
      files: [],
      skipped: [],
      git: { commitsIncluded: 0, commitsTotal: 0 },
      reference: [],
      overBudget: false,
    }),
  );
  run.state.cacheKey = CACHE_KEY;
  await run.save();
  await fs.promises.mkdir(run.path("ir"), { recursive: true });
  await fs.promises.writeFile(run.path("ir", "feature_ir.json"), JSON.stringify(sampleIr()));
  await fs.promises.mkdir(run.path("workspace", "demo"), { recursive: true });
  await fs.promises.writeFile(run.path("workspace", "demo", "add.go"), "package demo\n\nfunc Add(a, b int) int { panic(\"todo\") }\n");
  await fs.promises.writeFile(run.path("workspace", "demo", "add_test.go"), "package demo\n\nimport \"testing\"\n\nfunc TestAddBasic(t *testing.T) {}\nfunc TestAddNeg(t *testing.T) {}\n");
  return run;
}

export function sampleIr(): FeatureIR {
  return FeatureIR.parse({
    projectName: "demo",
    summary: "demo lib",
    sourceLanguage: "python",
    targetLanguage: "go",
    packageName: "demo",
    sourceToolchain: { language: "python", oracleFile: "oracle/o.py", oracleCmd: "python3 oracle/o.py" },
    targetToolchain: {
      language: "go",
      buildCmd: "go build ./...",
      testCmd: "go test ./...",
      stubBody: "panic(\"todo\")",
      oracleFile: "cmd/oracle/main.go",
      oracleCmd: "go run ./cmd/oracle",
    },
    crossLanguageShiftNotes: ["Python ints are unbounded; Go ints are not."],
    globalTypes: [{ name: "Result", targetPath: "demo/types.go", definition: "type Result struct { Value int }" }],
    modules: [
      {
        id: "base",
        title: "Base helpers",
        targetPath: "demo/base.go",
        testPath: "demo/base_test.go",
        testNamePrefix: "TestBase",
        sourceFiles: ["lib/base.py"],
        publicSignatures: ["func Base() int"],
      },
      {
        id: "add",
        title: "Addition",
        targetPath: "demo/add.go",
        testPath: "demo/add_test.go",
        testNamePrefix: "TestAdd",
        sourceFiles: ["lib/util.py"],
        dependsOn: ["base"],
        publicSignatures: ["func Add(a, b int) int", "func Sum(xs []int) int"],
        behavioralRules: ["Add is commutative"],
        edgeCasesFromHumanTests: ["Add(-1, 1) == 0 (tests/test_util.py:12)"],
        gitHistoryHazards: ["abc123: overflow was silently wrapped"],
        untestedDarkBehaviors: ["Sum of empty slice is 0"],
      },
    ],
    equivalenceContract: { operations: [{ name: "add", description: "adds", argsSchema: "[int,int]", sourceCall: "add(a,b)", targetCall: "Add(a,b)" }], errorMapping: { source: "ValueError", target: "error" } },
  });
}

export interface FakeSavant {
  calls: SavantCallRequest[];
  call: (req: SavantCallRequest) => Promise<SavantCallResult>;
}

/** A SavantClient stand-in: answers are taken from the list (the last one repeats). */
export function fakeSavant(answers: string[] | ((req: SavantCallRequest, n: number) => string) = ["ANSWER"]): FakeSavant {
  const calls: SavantCallRequest[] = [];
  return {
    calls,
    async call(req) {
      calls.push(req);
      const n = calls.length;
      const text = typeof answers === "function" ? answers(req, n) : (answers[n - 1] ?? answers[answers.length - 1] ?? "");
      return {
        text,
        warm: true,
        rawUsage: null,
        record: {
          n,
          purpose: req.purpose,
          cacheKey: req.prefix?.cacheKey ?? "",
          effort: req.effort,
          maxTokens: req.maxTokens,
          taskText: req.taskText,
          responseText: text,
          usage: { promptTokens: 1000, cachedTokens: 950, completionTokens: 40, reasoningTokens: 10 },
          costUsd: 0.0002,
          ttftMs: 120,
          durationMs: 800,
          startedAt: new Date().toISOString(),
          requestBytes: 4000,
        },
      };
    },
  };
}
