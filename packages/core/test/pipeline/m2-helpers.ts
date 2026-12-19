// Helpers for the lift/red tests: a run folder with a fake pack, a fake SubQ (SSE) fetch and a sample IR answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type Config } from "../../src/config";
import { createRun, type Run } from "../../src/run";

export async function tmp(prefix: string): Promise<string> {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}

export function cfgFor(runsDir: string): Config {
  const c = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant-low" });
  c.runsDir = runsDir;
  return c;
}

export const PREFIX = "SUBMIGRATE ARCHIVE v1 · repo: demo @ abc · target: go\n=== SECTION 1 ===\n(none)\n=== END OF IMMUTABLE REPOSITORY ARCHIVE ===\n";

/** A run whose pack stage is already done (pack/prefix.txt + pack/manifest.json written by hand). */
export async function packedRun(base: string, to: string): Promise<Run> {
  const repo = path.join(base, "demo-repo");
  await fs.promises.mkdir(repo, { recursive: true });
  await fs.promises.writeFile(path.join(repo, "a.py"), "x = 1\n");
  const run = await createRun(cfgFor(path.join(base, "runs")), { input: repo, to });
  await fs.promises.mkdir(run.path("pack"), { recursive: true });
  await fs.promises.writeFile(run.path("pack", "prefix.txt"), PREFIX);
  await fs.promises.writeFile(
    run.path("pack", "manifest.json"),
    JSON.stringify({
      cacheKey: "submigrate-demo-" + to + "-0123456789ab",
      prefixSha256: "0".repeat(64),
      bytes: PREFIX.length,
      estTokens: 1000,
      sections: [],
      files: [],
      skipped: [],
      git: { commitsIncluded: 0, commitsTotal: 0 },
      reference: [],
      overBudget: false,
    }),
  );
  run.state.sourceLanguage = "python";
  await run.save();
  await run.setStage("pack", "done");
  return run;
}

export interface Captured {
  body: Record<string, unknown>;
  headers: Headers;
}

function chunk(delta: Record<string, unknown>): string {
  return "data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n";
}

export function sseAnswer(text: string, usage: { prompt: number; cached: number; completion: number }): Response {
  const mid = Math.floor(text.length / 2);
  const body =
    chunk({ role: "assistant", content: "" }) +
    chunk({ content: text.slice(0, mid) }) +
    chunk({ content: text.slice(mid) }) +
    "data: " +
    JSON.stringify({
      id: "c",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      choices: [],
      usage: {
        prompt_tokens: usage.prompt,
        completion_tokens: usage.completion,
        total_tokens: usage.prompt + usage.completion,
        prompt_tokens_details: { cached_tokens: usage.cached },
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    }) +
    "\n\n" +
    "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A fake SubQ: each call takes the next answer; the first call is cold, later ones are 99% cached. */
export function fakeSubq(answers: string[], captured: Captured[]): typeof fetch {
  let n = 0;
  return (async (_input: unknown, init?: RequestInit) => {
    captured.push({ body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>, headers: new Headers(init?.headers) });
    const text = answers[Math.min(n, answers.length - 1)]!;
    const cold = n === 0;
    n++;
    return sseAnswer(text, { prompt: 1_600_000, cached: cold ? 0 : 1_584_000, completion: 900 });
  }) as typeof fetch;
}

export function module_(id: string, dependsOn: string[] = []) {
  return {
    id,
    title: "Module " + id,
    targetPath: id + ".go",
    testPath: id + "_test.go",
    testNamePrefix: "Test" + id[0]!.toUpperCase() + id.slice(1),
    sourceFiles: ["src/" + id + ".py"],
    dependsOn,
    publicSignatures: ["func New" + id + "() int"],
    behavioralRules: ["rule for " + id],
    edgeCasesFromHumanTests: ["tests/test_" + id + ".py::test_edge"],
    gitHistoryHazards: ["abc1234: bug in " + id],
    untestedDarkBehaviors: [],
  };
}

export function sampleLiftObject(over: Record<string, unknown> = {}, vectorCount = 32): Record<string, unknown> {
  return {
    schemaVersion: 1,
    projectName: "demo",
    summary: "A demo library.",
    sourceLanguage: "python",
    targetLanguage: "go",
    packageName: "demo",
    sourceToolchain: { language: "python", oracleFile: "submigrate_oracle_source.py", oracleCmd: "python3 submigrate_oracle_source.py", env: { PYTHONPATH: "<sourceDir>" } },
    targetToolchain: { language: "go", buildCmd: "make it so", unknownField: null },
    features: [{ id: "f1", title: "Search", description: "search things", evidence: ["a.py:1"] }],
    crossLanguageShiftNotes: ["dicts become structs"],
    globalTypes: [{ name: "Token", targetPath: "types.go", definition: "type Token struct{ Kind string }", notes: null }],
    modules: [module_("lexer"), module_("parser", ["lexer"]), module_("interp", ["parser", "lexer"])],
    darkCode: [],
    equivalenceContract: {
      operations: [{ name: "search", description: "search", argsSchema: "[expr, data]", sourceCall: "jmespath.search(args[0], args[1])", targetCall: "demo.Search(args[0], args[1])" }],
      errorCategories: ["parse"],
      errorMapping: { source: "exception class", target: "error type" },
      notes: [],
    },
    vectors: Array.from({ length: vectorCount }, (_, i) => ({ id: "v" + (i + 1), op: "search", args: ["foo", { foo: i, nothing: null }], why: "case " + i })),
    ...over,
  };
}

export const asJsonAnswer = (o: unknown): string => "Here is the plan.\n```json\n" + JSON.stringify(o, null, 2) + "\n```\n";
