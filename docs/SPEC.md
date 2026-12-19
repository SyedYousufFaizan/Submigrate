# SubMigrate — Spec Sheet (v1)

> **Version** 1.0 · 2026-12-19 · **Status:** approved for build
> **Companion:** [PLAN.md](PLAN.md) — the step-by-step build plan with checks.
> **Background & contest strategy:** [../submigrate.md](../submigrate.md). Where this file and submigrate.md disagree, **this file wins** (it includes the later decisions: TypeScript, CLI-first, SSE).

---

## 0. How to read this

- This file says **what** we build. PLAN.md says **in what order** and **how to check** each step.
- Unfamiliar words are explained in §2.
- Labels: **MUST** = needed for the contest submission. **SHOULD** = build if time allows. **LATER** = after the contest.
- Code blocks with TypeScript types are the **contracts**. Implement them exactly (as zod schemas). Field names matter: the CLI, server and Studio all depend on them.

---

## 1. What SubMigrate is

SubMigrate moves a whole codebase from one programming language to another — for example, a Python library to Go — and **proves** the new code behaves like the old code.

It works in five stages:

1. **Pack** — Put the whole repo (tests, source, git history) plus reference material for the target language into one big text of about 1.5–3 million tokens.
2. **Lift** — SubQ Savant 1.4 reads all of it in one request and writes a plan: the modules, the exact function signatures in the new language, the tricky edge cases, the build order, and a set of test inputs.
3. **Red** — Savant writes the new project as empty shells ("stubs") plus real tests. It compiles, and every test fails. That's the starting line.
4. **Lower** — Coder models fill in one module each, in build order. When they need to know something about the rest of the repo, they ask Savant, who still holds the whole repo in its (cached) memory.
5. **Verify** — We run the same inputs through the old code and the new code and compare the outputs. We also measure speed.

You use it from the **terminal first** (CLI). A **web Studio** shows the same runs live. A **desktop app** comes later, from the same code.

```bash
submigrate run https://github.com/jmespath/jmespath.py --to go
```

---

## 2. Words you need

| Word | Meaning |
|---|---|
| Token | A small piece of text (about 4 characters). Models count input and output in tokens. |
| Context window | How much text a model can read in one request. Savant 1.4: 4,194,304 tokens (input + output together). |
| Prefix / packed archive | The big text built in Stage 0. Every Savant request starts with exactly these bytes. |
| Prompt caching | If a request starts with the same bytes as an earlier one, the provider reuses the earlier work. Savant charges $0.01 per million cached input tokens instead of $0.10. |
| Cache key | A label (`prompt_cache_key`) we send so the provider knows which cached prefix to reuse. |
| Cold / warm call | Cold = first call, nothing cached yet. Warm = a later call that hits the cache. |
| Feature IR | "Intermediate representation". The plan Savant writes in Stage 1 (`feature_ir.json`): what the code does, in language-neutral terms, plus the locked target API. |
| ToolchainSpec | The commands to build, test and run a project in a language (e.g. `go test -json ./...`). |
| Preset | A hand-written, known-good ToolchainSpec for a language we support well (Go, Rust, TypeScript, Python). |
| Module | One unit of work: one target source file plus its test file. |
| DAG | "Directed acyclic graph": which modules depend on which, with no loops. |
| Wave | A group of modules whose dependencies are all finished. Wave 0 has no dependencies. Modules in one wave are built in parallel. |
| Stub | A function with the right name and types but no real body. Calling it fails on purpose. |
| RED / GREEN | RED = tests fail. GREEN = tests pass. We go from 0/N to N/N. |
| Worker | A coder model (Claude, GPT, Gemini, or Savant at low effort) that writes one module. |
| Work order | The small (~5K token) brief a worker receives for its module. |
| Oracle | Savant answering a question using the whole packed repo. Workers call it with the `query_global_oracle` tool; humans use the chat. |
| Escalation | When a worker fails twice, Savant (who sees everything) fixes it. |
| Vector | One test input for the equivalence check, e.g. `{"op":"search","args":["foo.bar",{"foo":{"bar":1}}]}`. |
| Parity | Old and new code give the same output for a vector. Parity % = matching vectors ÷ all vectors. |
| Source oracle / target oracle | Two tiny programs (one in the old language, one in the new) that read vectors as JSON on stdin and print results as JSON on stdout. |
| Run | One migration attempt. It lives in its own folder, `runs/<runId>/`. |
| Event | One line in `runs/<runId>/events.jsonl` describing something that happened. CLI and Studio both read events. |
| SSE | Server-Sent Events: a simple way for a server to push a stream of messages to a browser. |
| TTFT | Time to first token: how long until a model starts answering. |

---

## 3. Goals and non-goals

### 3.1 Goals (MUST)

- **G1.** Migrate a real 5–40 file library end-to-end with one command, using real API calls.
- **G2.** Savant does the long-context work: every Savant call carries the full packed archive (1.5M–3.0M tokens) under one cache key.
- **G3.** Native tests go from 0/N (RED) to N/N (GREEN). Counts come from real test-runner output.
- **G4.** Equivalence check against the original code, with real outputs and in-process timing.
- **G5.** Every number shown (tokens, cache %, cost, tests, parity, speedup) comes from a real API response or a real subprocess. **No fake numbers in real runs.**
- **G6.** CLI first. Studio and (later) desktop are views of the same run folders.
- **G7.** The architecture works for any language pair. Verified on at least one pair (two if time).

### 3.2 Non-goals (v1)

- Multi-user, login, billing, cloud hosting.
- C/C++ FFI, GUI apps, OS-level code. We target pure-logic libraries: parsers, validators, data tools, CLIs.
- Copying source-language mocking tricks 1:1 into the new tests.
- Claiming support for languages we haven't verified. We say: "language-agnostic design, verified on X and Y".

### 3.3 Contest must-haves

Deadline **Sat 19 Dec 2026, 13:29 IST** (submit by **13:10 IST**).

- Public GitHub repo with a README section **"How SubQ Savant 1.4 is used & why RAG / short-context fails"**.
- At least one real verified migration under `examples/`.
- 40–55 s demo video; X post with repo link + `@subquadratic` + `#BuiltWithSavant #contest`; entry form at subq.ai/contextmax.

---

## 4. Decisions (already made — don't reopen without the human)

| # | Decision | Why |
|---|---|---|
| D1 | The harness is written in **TypeScript** and run with **Bun** during development. | One language for CLI, server, Studio and the future desktop app. Shared types everywhere. |
| D2 | `packages/core` uses only Node-standard APIs (`node:fs`, `node:child_process`, `node:crypto`, `node:path`…). **No `Bun.*` in core.** | So Electron (which runs Node) can host core later. Apps may use Bun features. |
| D3 | **CLI first.** Every feature is a CLI command first. The Studio calls the same core functions. | Scriptable, testable, and a demo fallback. |
| D4 | Live updates use **SSE** + plain HTTP POST (not WebSockets). | Same code on Bun and Node, simpler, browsers reconnect automatically. |
| D5 | Savant via the `openai` npm SDK pointed at `https://api.subq.ai/v1`. Claude workers via `@anthropic-ai/sdk`. OpenAI and Gemini workers via the `openai` SDK (Gemini through its OpenAI-compatible endpoint). | Official SDKs, fewest moving parts. |
| D6 | Default worker: **Claude Opus 5.5** (`claude-opus-5-5`) when Claude credentials exist; else OpenAI when `OPENAI_API_KEY` + `OPENAI_MODEL` are set; else **savant-low**. | The spec asks for Opus; the app must still run with only a SubQ key. |
| D7 | Savant proposes a ToolchainSpec, but for Go / Rust / TypeScript / Python our **presets override** the commands. | LLM-guessed commands are the biggest new risk (see §11). |
| D8 | Test counts come from parsers for known runners; unknown runners report only pass/fail from the exit code. | Reliable numbers. |
| D9 | v1 keeps every Savant request under **20 MiB** by trimming the reference pack. Files API fallback = LATER. | The inline cap is 25 MiB; ~2.4M tokens ≈ 9–10 MB, so we don't need the fallback yet. |
| D10 | Token counts shown to users come from Savant's `usage`. Local counts are estimates, always labelled "est.". | Local tokenizers don't match Savant's. |
| D11 | Models return code as **FILE blocks** (§14.2), never as JSON-escaped strings. | Far fewer parse failures. |
| D12 | Studio UI: **React + plain CSS**, bundled with `bun build` (no Vite/webpack config). | Reusable in Electron later; zero config. |
| D13 | Desktop app = **Electron**, LATER. Core runs in Electron's main process unchanged. | Lowest effort for a Node-based core. |
| D14 | Flagship pair: **jmespath.py → Go**. Second pair (SHOULD): **jmespath.py → Rust** (reuses source oracle and vectors). | Crisp JSON in/out, official compliance tests, long git history, fast Go builds. |
| D15 | The Claude worker uses a **manual tool loop** on the Messages API (not Managed Agents, not the SDK tool runner). | We host the loop locally, need per-call events, write-permission checks and multi-provider parity. |

---

## 5. The pipeline at a glance

```text
 repo (local path or GitHub URL)
   │
   ▼
[Stage 0 PACK]   tests + source + git log -p + target reference  →  prefix.txt (1.5M–3.0M tok) + cache key
   │             (no model call)
   ▼
[Stage 1 LIFT]   Savant · effort high · COLD  →  feature_ir.json + vectors.json
   │
   ▼
[Stage 2 RED]    Savant · effort high · WARM  →  manifests + shared types + stubs + native tests
   │             build must pass · tests run · 0/N
   ▼
[Stage 3 LOWER]  per wave: workers in parallel (tool query_global_oracle → Savant WARM, effort low)
   │             build + test after each wave · 2 worker attempts · then Savant escalation (high, WARM)
   │             goal: N/N
   ▼
[Stage 4 VERIFY] Savant writes source + target oracles (WARM) → run vectors through both
                 compare outputs · time in-process · mismatch → Savant fix (max 2 rounds)
                 → equivalence_report.json
```

Every stage: reads inputs from the run folder → writes outputs to the run folder → emits events → marks itself done in `run.json`. So any stage can be resumed or re-run on its own.

---

## 6. Architecture

### 6.1 Repository layout

```text
submigrate/
├── package.json              # bun workspaces; scripts: submigrate, typecheck, test, studio:build, studio
├── tsconfig.json             # strict TypeScript for all packages/apps
├── .env.example              # variable NAMES only, never values
├── .gitignore                # node_modules, runs/, .env, dist/, apps/studio/dist
├── docs/
│   ├── SPEC.md               # this file
│   ├── PLAN.md               # build plan
│   ├── DECISIONS.md          # small decisions made during the build
│   └── API_NOTES.md          # facts verified against the real SubQ API
├── docs_corpus/              # short hand-written idiom sheets per target language
│   └── go.md  rust.md  typescript.md  python.md
├── packages/
│   ├── schemas/src/          # zod schemas + types (§8) + pure view reducer (§17.3). Depends only on zod.
│   │   ├── index.ts
│   │   └── view.ts
│   └── core/src/
│       ├── index.ts          # public API (§6.3)
│       ├── config.ts         # build + validate Config from an env object
│       ├── run.ts            # create/open runs, run.json, checkpoints
│       ├── events.ts         # EventBus: append events.jsonl + notify subscribers
│       ├── providers/
│       │   ├── savant.ts     # SavantClient (§9)
│       │   ├── ratelimit.ts  # token bucket + semaphore
│       │   └── workers/      # claude.ts, openai.ts (OpenAI, Gemini, savant-low), tools.ts, index.ts
│       ├── packer/           # walk.ts, classify.ts, git.ts, reference.ts, pack.ts
│       ├── toolchain/        # presets.ts, detect.ts, runner.ts, parsers/*.ts
│       ├── llm/              # prompts.ts, fileblocks.ts, json.ts
│       ├── pipeline/         # dag.ts, lift.ts, red.ts, workorder.ts, lower.ts, verify.ts, compare.ts, pipeline.ts
│       └── util/             # hash.ts, paths.ts, proc.ts, cost.ts, redact.ts
├── apps/
│   ├── cli/src/              # commander + @clack/prompts + live renderer
│   ├── server/src/           # Hono app: REST + SSE + serves the Studio
│   └── studio/               # React UI: index.html, src/*.tsx, src/styles.css → dist/
├── fixtures/demo-run/        # hand-made sample run for UI work and tests (clearly marked FIXTURE)
├── examples/                 # verified real migrations (copied with `submigrate export`)
└── runs/                     # real runs (gitignored)
```

### 6.2 Dependency rules

- `schemas` depends only on `zod`. It must also run in the browser.
- `core` depends on `schemas` and the SDKs. It never imports from `apps/*`.
- `apps/*` depend on `core` and `schemas`. Apps never call providers directly. The Studio (browser) imports only `schemas`.
- **Only apps read `process.env`.** They build a `Config` object and pass it to core.

### 6.3 Core public API (`packages/core/src/index.ts`)

```ts
loadConfig(env: Record<string, string | undefined>): Config
createRun(cfg: Config, opts: RunOptions): Promise<Run>      // makes runs/<id>/ and run.json
openRun(cfg: Config, runId: string): Promise<Run>
listRuns(cfg: Config): Promise<RunSummary[]>

pack(run: Run): Promise<PackManifest>
lift(run: Run): Promise<FeatureIR>
red(run: Run): Promise<TestSummary>
lower(run: Run): Promise<TestSummary>
verify(run: Run): Promise<EquivalenceReport>
runPipeline(run: Run, o?: { from?: StageName; to?: StageName; review?: boolean; force?: boolean }): Promise<RunState>

askOracle(run: Run, q: { question: string; asker: "user" | "worker"; moduleId?: string }): Promise<OracleAnswer>
remigrateModule(run: Run, moduleId: string, instructions: string): Promise<TestSummary>   // SHOULD
exportRun(run: Run, outDir: string): Promise<string>
detectToolchains(): Promise<DetectedToolchain[]>
ping(cfg: Config): Promise<PingResult>

// on every Run:
run.state: RunState
run.events.subscribe(fn: (e: RunEvent) => void): () => void
run.events.readAll(fromSeq?: number): Promise<RunEvent[]>

interface RunOptions { input: string; to: string; framework?: string; worker?: WorkerSpec }
interface TestSummary { total: number; passed: number; failed: number; byModule: Record<string, { passed: number; total: number }> }
interface OracleAnswer { qid: string; answer: string; usage: SavantUsage; costUsd: number; ttftMs: number | null; durationMs: number }
interface DetectedToolchain { name: string; version: string; path: string }
```

---

## 7. The run folder

`runId` format: `<slug>-<target>-<YYYYMMDD-HHMMSS>`, e.g. `jmespath-py-go-20261219-101502`.

```text
runs/<runId>/
├── run.json                  # RunState (§8.2): config, stage statuses, module statuses, totals
├── events.jsonl              # one RunEvent per line (§8.10)
├── source/                   # full git clone (only when the input is a URL)
├── pack/
│   ├── prefix.txt            # the packed archive (exact bytes sent to Savant)
│   └── manifest.json         # PackManifest (§8.3)
├── ir/
│   ├── feature_ir.json       # FeatureIR (§8.5)
│   ├── vectors.json          # Vector[] (§8.5)
│   └── lift_raw.md           # raw model text of the lift answer
├── stubs/                    # copy of the workspace right after RED (used to revert a broken module)
├── workspace/                # the target project = the migrated code
├── oracle/                   # source oracle program + raw oracle outputs
├── calls/NNN-<purpose>.json  # every Savant call (SavantCallRecord §8.8) — never contains the prefix
├── workers/<moduleId>.jsonl  # worker transcripts (messages + tool calls)
└── reports/
    ├── red.json              # RED baseline TestSummary
    ├── tests-final.json      # final TestSummary
    └── equivalence_report.json
```

Rules:

- **Local path input:** we read the repo in place and never write into it. **URL input:** we clone into `source/`.
- **Done means done:** a stage is done only when `run.json` says `done` **and** its output files exist and validate.
- `resume` starts from the first stage that isn't done. `--force` re-runs a stage and every stage after it.
- Stage 3 keeps a status per module in `run.json`, so `resume` skips modules that are already green.

---

## 8. Data contracts

Implement each as a zod schema in `packages/schemas/src/index.ts` and export the inferred type (`export type X = z.infer<typeof X>`). Validate everything that comes from disk, from a model, or from the network.

### 8.1 Config

```ts
interface Config {
  runsDir: string;                         // default "./runs"
  subq: { apiKey: string; baseURL: string; model: string; inputTPM: number; maxConcurrent: number; stream: boolean };
  worker: WorkerSpec;
  workerConcurrency: number;               // default 4
  budgets: { totalTokens: number; historyTokens: number; maxBytes: number };   // 2_400_000 · 900_000 · 20 MiB
  limits: {
    buildTimeoutMs: number;                // 180_000
    testTimeoutMs: number;                 // 300_000
    oracleTimeoutMs: number;               // 120_000
    maxOracleCallsPerWorker: number;       // 3 per attempt
    maxOracleCallsPerRun: number;          // 40
    maxRunUsd: number;                     // 10 — stop gracefully above this (Savant + workers)
  };
  prices: {
    savant: { input: number; cachedInput: number; output: number };      // USD per 1M tokens: 0.10 · 0.01 · 0.50
    workers: Record<string, { input: number; output: number }>;         // e.g. "claude-opus-5-5": 4 · 20
  };
}

type WorkerSpec =
  | { kind: "claude"; model: string; effort: "low" | "medium" | "high" | "xhigh" | "max" }
  | { kind: "openai"; model: string; baseURL?: string }
  | { kind: "gemini"; model: string }
  | { kind: "savant-low" };
// API keys are NOT part of WorkerSpec (so they never land in run.json). Providers read them from Config secrets held in memory only.
```

### 8.2 RunState (`run.json`)

```ts
type StageName = "pack" | "lift" | "red" | "lower" | "verify";
type StageStatus = "pending" | "running" | "done" | "failed" | "skipped";
type ModuleStatus = "pending" | "coding" | "oracle" | "healing" | "escalated" | "green" | "failed" | "reverted";

interface RunState {
  schemaVersion: 1;
  runId: string;
  fixture?: boolean;                       // true ONLY for fixtures/demo-run; UI must show a FIXTURE badge
  createdAt: string;                       // ISO time
  input: { kind: "path" | "url"; value: string; sourceDir: string; headSha: string };
  sourceLanguage: string;                  // detected, e.g. "python"
  target: { language: string; framework?: string };
  workerLabel: string;                     // e.g. "claude:claude-opus-5-5"
  cacheKey?: string;
  stages: Record<StageName, { status: StageStatus; startedAt?: string; finishedAt?: string; error?: string }>;
  modules: Record<string, { status: ModuleStatus; wave: number; attempts: number; escalations: number }>;
  totals: Totals;
  awaitingReview?: boolean;                // true when paused by --review after lift
  calibration?: { estTokens: number; realPromptTokens: number };   // set after the first Savant call
}

interface Totals {
  savant: { calls: number; promptTokens: number; cachedTokens: number; completionTokens: number; reasoningTokens: number; costUsd: number; warmPromptTokens: number; warmCachedTokens: number };
  workers: { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null };
  tests?: { passed: number; failed: number; total: number };
  parity?: { matched: number; total: number };
  speedupX?: number;
}
```

### 8.3 PackManifest (`pack/manifest.json`)

```ts
interface PackManifest {
  cacheKey: string;            // "submigrate-" + slug + "-" + target + "-" + first 12 hex of sha256(prefix)
  prefixSha256: string;
  bytes: number;
  estTokens: number;           // local estimate (§12.5)
  sections: Array<{ id: 1 | 2 | 3 | 4; title: string; files: number; bytes: number; estTokens: number; truncated: boolean; note?: string }>;
  files: Array<{ section: 1 | 2 | 4; path: string; bytes: number; estTokens: number }>;
  skipped: Array<{ path: string; reason: string }>;
  git: { commitsIncluded: number; commitsTotal: number; newestIncluded?: string; oldestIncluded?: string };
  reference: Array<{ source: string; files: number; estTokens: number }>;
  overBudget: boolean;
}
```

### 8.4 ToolchainSpec

```ts
interface ToolchainSpec {
  language: string;                        // "go", "rust", "typescript", "python", or anything else
  preset?: "go" | "rust" | "typescript" | "python";   // set when a preset was applied
  manifestFiles: Record<string, string>;   // relative path → file content (e.g. "go.mod")
  setupCmds: string[];                     // run once after manifests are written (e.g. "bun install"); may be empty
  buildCmd: string;                        // MUST compile the code AND the tests, without running tests
  testCmd: string;
  testParser: "go-json" | "cargo" | "vitest-json" | "pytest" | "exit-code";
  stubBody: string;                        // e.g. panic("submigrate: not implemented")
  oracleFile: string;                      // where the target oracle program lives (relative to workspace)
  oracleCmd: string;                       // runs the target oracle (stdin → stdout)
}

interface SourceToolchain {
  language: string;
  oracleFile: string;                      // relative to runs/<id>/oracle/
  oracleCmd: string;                       // run with cwd = runs/<id>/oracle/
  env?: Record<string, string>;            // e.g. { PYTHONPATH: "<sourceDir>" } — placeholder <sourceDir> is replaced by code
}
```

### 8.5 FeatureIR (`ir/feature_ir.json`) and Vector (`ir/vectors.json`)

```ts
interface FeatureIR {
  schemaVersion: 1;
  projectName: string;
  summary: string;                         // 2–5 sentences: what the library does
  sourceLanguage: string;
  targetLanguage: string;
  targetFramework?: string;
  packageName: string;                     // target package / crate / module name
  sourceToolchain: SourceToolchain;
  targetToolchain: ToolchainSpec;          // AFTER the preset merge (§11.2)
  features: Array<{ id: string; title: string; description: string; evidence: string[] }>;  // evidence = file:line, test names
  crossLanguageShiftNotes: string[];       // e.g. "dynamic dict nodes → tagged struct ASTNode"
  globalTypes: Array<{ name: string; targetPath: string; definition: string; notes?: string }>;
  modules: ModuleSpec[];
  darkCode: Array<{ description: string; sourceRef: string; coveredByModule?: string }>;
  equivalenceContract: EquivalenceContract;
  waves?: string[][];                      // computed by code after validation, not by the model
}

interface ModuleSpec {
  id: string;                              // unique, [a-z0-9_-]+
  title: string;
  targetPath: string;                      // relative to workspace
  testPath: string;                        // relative to workspace
  testNamePrefix: string;                  // every test in testPath starts with this, e.g. "TestLexer"
  sourceFiles: string[];                   // original files this module replaces
  dependsOn: string[];                     // module ids
  publicSignatures: string[];              // exact declarations in the target language
  behavioralRules: string[];
  edgeCasesFromHumanTests: string[];       // each with a reference, e.g. "tests/test_lexer.py::test_unicode"
  gitHistoryHazards: string[];             // each with a commit hash
  untestedDarkBehaviors: string[];
}

interface EquivalenceContract {
  operations: Array<{
    name: string;                          // e.g. "search"
    description: string;
    argsSchema: string;                    // prose or JSON-schema-like text describing args[]
    sourceCall: string;                    // how the source oracle calls it, e.g. "jmespath.search(args[0], args[1])"
    targetCall: string;                    // how the target oracle calls it, e.g. "jmespath.Search(args[0], args[1])"
  }>;
  errorCategories: string[];               // e.g. ["lexer", "parse", "type", "arity", "unknown_function"]
  errorMapping: { source: string; target: string };   // prose: how each side maps its errors to categories
  notes: string[];                         // e.g. number formatting rules
}

interface Vector { id: string; op: string; args: unknown[]; why: string; ref?: string }
```

### 8.6 Oracle input/output (both oracles, every language)

**stdin** (one JSON object):

```json
{ "iterations": 50, "vectors": [ { "id": "v01", "op": "search", "args": ["foo.bar", { "foo": { "bar": 42 } }] } ] }
```

**stdout** (exactly one JSON object and nothing else — logs go to stderr):

```json
{
  "results": [
    { "id": "v01", "ok": true, "value": 42 },
    { "id": "v02", "ok": false, "errorCategory": "parse", "errorMessage": "Expecting: identifier" }
  ],
  "iterations": 50,
  "elapsedMs": 12.7
}
```

Rules:
- `results` come from the first iteration.
- `elapsedMs` = time to run **all vectors × iterations**, measured **inside the process** with a monotonic clock. It excludes process start-up and reading stdin.
- An unexpected exception → `ok: false, errorCategory: "internal"`.

### 8.7 EquivalenceReport (`reports/equivalence_report.json`)

```ts
interface OracleResult { id: string; ok: boolean; value?: unknown; errorCategory?: string; errorMessage?: string }

interface EquivalenceReport {
  runId: string;
  pair: string;                            // e.g. "python → go"
  vectors: number;
  matched: number;
  parityPct: number;                       // 0–100, one decimal
  mismatches: Array<{ id: string; input: Vector; source: OracleResult; target: OracleResult; diff: string[] }>;
  timing: { iterations: number; sourceMs: number; targetMs: number; speedupX: number; method: "in-process" };
  fixRounds: number;
  savant: Totals["savant"];
  cacheHitPctWarm: number;                 // warmCachedTokens ÷ warmPromptTokens × 100
  generatedAt: string;
}
```

### 8.8 SavantCallRecord (`calls/NNN-<purpose>.json`)

```ts
type SavantPurpose = "ping" | "lift" | "lift-repair" | "red" | "red-heal" | "oracle" | "chat" | "escalation" | "oracles" | "oracle-heal" | "mismatch-fix";

interface SavantUsage { promptTokens: number; cachedTokens: number; completionTokens: number; reasoningTokens: number }

interface SavantCallRecord {
  n: number;                               // 1, 2, 3 … per run
  purpose: SavantPurpose;
  cacheKey: string;
  effort: "low" | "high" | "max";
  maxTokens: number;
  taskText: string;                        // the dynamic tail only — NEVER the prefix
  responseText: string;
  usage: SavantUsage | null;               // null if the API didn't return usage
  costUsd: number;
  ttftMs: number | null;
  durationMs: number;
  startedAt: string;
  requestBytes: number;
  error?: string;
}
```

### 8.9 WorkOrder

```ts
interface WorkOrder {
  moduleId: string;
  wave: number;
  text: string;                            // the brief itself (template §14.6)
  estTokens: number;
  allowedWritePaths: string[];             // normally just [module.targetPath]
}
```

### 8.10 RunEvent (`events.jsonl`)

Envelope (every line):

```ts
interface RunEvent { v: 1; seq: number; ts: string; runId: string; type: EventType; payload: object }
// seq starts at 1, goes up by 1, is never reused. ts is ISO time.
```

| type | payload | emitted when |
|---|---|---|
| `run_started` | `{ input, target, worker }` | a run begins |
| `stage_started` | `{ stage }` | a stage begins |
| `stage_finished` | `{ stage, status, durationMs, error? }` | a stage ends |
| `context_packed` | `{ cacheKey, estTokens, bytes, sections: [{ id, title, estTokens, files }] }` | pack done |
| `savant_call` | `{ n, purpose, effort, promptTokens, cachedTokens, completionTokens, reasoningTokens, costUsd, ttftMs, durationMs, cacheHitPct }` | every Savant call ends |
| `ir_lifted` | `{ modules: [{ id, title, wave, dependsOn, targetPath }], waves, features, darkCode, vectors, toolchain: { language, preset, buildCmd, testCmd } }` | lift validated |
| `files_written` | `{ by: "savant" \| "worker", moduleId?, paths }` | files written to workspace |
| `build_result` | `{ phase: "red" \| "wave" \| "heal" \| "verify" \| "final", wave?, ok, durationMs, errorCount, outputTail }` | after each build |
| `test_progress` | `{ phase, wave?, passed, failed, total, byModule }` | after each test run |
| `red_baseline` | `{ passed, failed, total }` | RED stage measured |
| `wave_started` | `{ wave, modules }` | a wave begins |
| `module_status` | `{ moduleId, status, attempt, note? }` | module status changes |
| `worker_note` | `{ moduleId, text }` (≤ 300 chars) | worker says something short |
| `oracle_query` | `{ qid, asker: "user" \| "worker", moduleId?, question }` | before an oracle call |
| `oracle_answer` | `{ qid, answer, promptTokens, cachedTokens, costUsd, ttftMs, durationMs }` | after an oracle call |
| `escalation` | `{ moduleId?, reason, filesChanged, testAmendments: [{ file, reason }] }` | Savant fix applied |
| `equivalence_result` | `{ round, vectors, matched, parityPct, sourceMs, targetMs, speedupX }` | after each compare |
| `totals` | `Totals` | after every model call or test run |
| `run_finished` | `{ status: "green" \| "partial" \| "failed", totals }` | run ends |
| `error` | `{ stage?, message }` | something failed |
| `log` | `{ level: "info" \| "warn", message }` | anything worth showing (e.g. "waiting for rate limit 18 s") |

The `totals` event makes the KPI bar trivial: the UI just shows the latest one.

---

## 9. Savant provider (`core/providers/savant.ts`)

### 9.1 Request shape

```ts
const client = new OpenAI({ apiKey, baseURL: "https://api.subq.ai/v1", maxRetries: 0 });  // we retry ourselves
client.chat.completions.create(
  {
    model: "subq-savant-1.4",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },                       // frozen text, §14.1
      { role: "user", content: prefix + "\n\n=== CURRENT TASK ===\n" + taskText },
    ],
    reasoning_effort: effort,              // "low" | "high" | "max" only
    max_tokens: maxTokens,                 // reasoning tokens share this budget
    stream: true,
    stream_options: { include_usage: true },
    prompt_cache_key: cacheKey,            // extra body field (cast the params type)
  },
  { headers: { "x-session-id": cacheKey } },
);
```

Hard rules:
- **Never send `temperature`.**
- `reasoning_effort` is only `"low"`, `"high"` or `"max"` — never `"none"`.
- **Never send `tools` and `response_format` together.** (We don't use `response_format` at all.)
- The user message **starts with the exact prefix bytes** — nothing before it, ever. The prefix already ends with `=== END OF IMMUTABLE REPOSITORY ARCHIVE ===`.
- Calls without the prefix (ping, savant-low worker) still send no `temperature`.

### 9.2 Usage and cost

```text
promptTokens     = usage.prompt_tokens
cachedTokens     = usage.prompt_tokens_details?.cached_tokens ?? 0
completionTokens = usage.completion_tokens
reasoningTokens  = usage.completion_tokens_details?.reasoning_tokens ?? 0
cost = (promptTokens − cachedTokens) × 0.10/1M + cachedTokens × 0.01/1M + billedOutput × 0.50/1M
billedOutput = completionTokens (+ reasoningTokens only if the API reports them separately — verify in M0)
```

A call is **warm** if it is not the first prefix call of the run. Warm calls add to `warmPromptTokens` / `warmCachedTokens`.

### 9.3 Rate limits and retries

- Before each call, estimate its input tokens (prefix estimate + task estimate).
- **Token bucket:** `inputTPM` (default 5,000,000) per rolling 60 s. **Semaphore:** `maxConcurrent` (default 1) calls at a time. Wait until both allow; while waiting, emit a `log` event ("waiting for SubQ rate limit, ~18 s").
- **429:** use the `retry-after` header if present, else back off 5 s → 10 s → 20 s → 40 s (+ random 0–1 s), max 5 tries.
- **5xx or network error:** same backoff, max 3 tries.
- **4xx other than 429:** don't retry; record the error and stop the stage with a clear message.

### 9.4 Timing, size and records

- **TTFT** = time until the first streamed delta (content or reasoning). **Duration** = until the stream ends.
- **Payload guard:** if the JSON body is larger than 22 MiB, throw `PayloadTooLargeError` ("lower --budget"). (D9)
- Write a `SavantCallRecord` for every call (success or failure), then emit `savant_call` and `totals`.
- If the stream ends without usage: set `usage: null`, emit a `log` warning. Don't re-send the call. If M0 shows streaming never returns usage, set `SUBQ_STREAM=false` (non-streaming mode must be implemented too).

### 9.5 Oracle batching (SHOULD)

Questions that arrive within 2 s of each other are combined into one call (max 4). The task numbers them; the answer is split by `### Q1`, `### Q2` … headings.

### 9.6 Unknowns to verify in M0/M2 (write answers in `docs/API_NOTES.md`)

1. Streaming works and returns usage in the last chunk.
2. Exact field names for cached and reasoning tokens.
3. Whether `completion_tokens` already includes reasoning tokens.
4. Whether `max_tokens` (vs `max_completion_tokens`) is accepted.
5. Whether tool calling works on `subq-savant-1.4` (needed for the savant-low worker).
6. (M2) Whether cached tokens count toward the 5M TPM limit (watch for 429s on back-to-back warm calls).
7. (M2) TTFT and duration of a cold and a warm ~2M-token call.

If `../savant-eval/src/savant_eval/providers/subq.py` is readable, use it as the reference for 1–5.

---

## 10. Worker providers (`core/providers/workers/`)

### 10.1 Interface

```ts
interface WorkerClient {
  label: string;                           // e.g. "claude:claude-opus-5-5"
  runToolLoop(input: {
    system: string;
    messages: WorkerMessage[];             // our neutral format; converted per provider
    tools: ToolDef[];
    maxTurns: number;                      // 16
    onTool: (name: string, args: unknown) => Promise<{ content: string; isError?: boolean }>;
    onText?: (text: string) => void;
  }): Promise<{ finalText: string; messages: WorkerMessage[]; usage: { input: number; output: number } }>;
}
```

Keep the whole conversation (`messages`) so fix turns can continue the same conversation.

### 10.2 Claude worker (MUST when Claude credentials exist)

- SDK `@anthropic-ai/sdk`, model `claude-opus-5-5` (override with `CLAUDE_MODEL`).
- `thinking: { type: "adaptive" }`, `output_config: { effort: "high" }` (override with `CLAUDE_EFFORT`; Opus 5.5 defaults to medium, so always set it).
- Streaming + `finalMessage()`, `max_tokens: 64000`.
- **Manual tool loop** (D15): loop while `stop_reason === "tool_use"`. Check for `max_tokens` and `refusal` stop reasons before running tools. Run all tool calls of one turn, return **all** results in **one** user message; failed tools return `is_error: true`.
- Append the full `response.content` (including thinking blocks) to the conversation, unchanged.
- Tools: `strict: true` and `eager_input_streaming: true`; **validate every tool input with zod** before running it.
- `tool_choice` stays `auto` (forced tool choice returns 400 on this model). Never send `temperature`.
- Server-side refusal fallback on by default: beta `server-side-fallback-2026-07-01` with `fallbacks: "default"` via `client.beta.messages`.
- Credentials: `ANTHROPIC_API_KEY`, or a browser sign-in with `ant auth login` (the zero-argument client picks either up).
- Price table: $4 input / $20 output per 1M tokens.
- **When implementing, load the `claude-api` skill and follow `typescript/claude-api/tool-use.md` — don't guess SDK names.**

### 10.3 OpenAI-compatible workers (OpenAI, Gemini, savant-low)

- `chat.completions.create` with `tools`; loop while `finish_reason === "tool_calls"`.
- **OpenAI:** model from `OPENAI_MODEL` (required — never hardcode a model name).
- **Gemini (SHOULD):** baseURL `https://generativelanguage.googleapis.com/v1beta/openai/` (verify), model from `GEMINI_MODEL`.
- **savant-low:** the SubQ client, **no prefix**, `reasoning_effort: "low"`, no `temperature`.

### 10.4 Worker tools (exact)

| Tool | Args | What it does |
|---|---|---|
| `read_file` | `{ path }` | Reads a workspace file, or an original source file when the path starts with `source/`. Returns at most 60 KB. |
| `write_file` | `{ path, content }` | Writes a **whole** file. Only paths in the work order's `allowedWritePaths`. Anything else returns an error: "not allowed — ask the oracle or mention it in your final message". |
| `list_files` | `{ dir? }` | Lists workspace files. |
| `query_global_oracle` | `{ question }` | Asks Savant (warm cache, effort low). Returns the answer text. Max 3 per worker attempt. |

**Workers can never write test files, manifests or shared-type files.** Only Savant (during escalation) may change those, and every such change is logged as an `escalation` event.

---

## 11. Toolchains (`core/toolchain/`)

### 11.1 Presets

| | **Go** (MUST) | **Rust** (MUST for 2nd pair) | **TypeScript** (SHOULD) | **Python as target** (SHOULD) |
|---|---|---|---|---|
| Manifests | `go.mod`: `module <packageName>` + `go 1.22` | `Cargo.toml` (edition 2021; deps `serde` + `serde_json` for the oracle) | `package.json` (type module; dev deps `typescript`, `vitest`) + strict `tsconfig.json` | `pyproject.toml` (optional) |
| Layout | one package at workspace root named `packageName`; tests in same package | `src/lib.rs` declares `pub mod x;` per module; tests in `tests/<module>_test.rs` | `src/*.ts`, tests `test/*.test.ts` | package dir + `tests/` |
| Setup | — | — | `bun install` | — |
| Build | `go test -count=1 -run ^$ ./...` (compiles tests, runs none) | `cargo test --no-run --quiet` | `bunx tsc --noEmit` | `python3 -m compileall -q .` |
| Test | `go test -count=1 -json ./...` | `cargo test --no-fail-fast` | `bunx vitest run --reporter=json` | `uv run --with pytest python -m pytest -q -rA` |
| Parser | `go-json` | `cargo` | `vitest-json` | `pytest` |
| Stub | `panic("submigrate: not implemented")` | `todo!("submigrate: not implemented")` | `throw new Error("submigrate: not implemented")` | `raise NotImplementedError("submigrate")` |
| Oracle file | `cmd/submigrate_oracle/main.go` | `src/bin/submigrate_oracle.rs` | `submigrate_oracle.ts` | `submigrate_oracle.py` |
| Oracle cmd | `go run ./cmd/submigrate_oracle` | `cargo run --quiet --release --bin submigrate_oracle` | `bun submigrate_oracle.ts` | `python3 submigrate_oracle.py` |

**Why the build commands matter:** `go build` and `cargo build` skip test files, so broken tests would only show up later. The commands above compile tests too.

**Go test guard (important):** in Go, a panic inside one test kills the whole test binary, so the other tests never report. Every Go test function must start with `defer submigrateGuard(t)`, and Stage 2 writes this file:

```go
// submigrate_guard_test.go
package <packageName>

import "testing"

func submigrateGuard(t *testing.T) {
	if r := recover(); r != nil {
		t.Errorf("panic: %v", r)
	}
}
```

(Rust, vitest and pytest already isolate failing tests.)

**Source side (Python, MUST for the flagship):** source oracle file `submigrate_oracle_source.py` in `runs/<id>/oracle/`, command `python3 submigrate_oracle_source.py`, env `PYTHONPATH=<sourceDir>`. Other source languages: Savant proposes the command; the runner's allowlist still applies.

### 11.2 Preset merge rule (after lift)

If the target language has a preset:
- Take `buildCmd`, `testCmd`, `testParser`, `stubBody`, `oracleFile`, `oracleCmd`, `setupCmds` **from the preset**.
- Manifests: the preset's files win. Savant may add dependencies only from an allowlist — Rust: `serde`, `serde_json`, `thiserror`, `regex`, `once_cell`, `indexmap`; Go: standard library only; TypeScript: none.
- Set `targetToolchain.preset`. Log every override as a `log` event.

No preset → use Savant's spec as-is, `testParser: "exit-code"` unless Savant names a known parser.

### 11.3 Command runner (`toolchain/runner.ts` + `util/proc.ts`)

`runCmd(cmd, { cwd, timeoutMs, env, stdin }) → { exitCode, stdout, stderr, durationMs, timedOut }`

- Split the command string into arguments (spaces, single and double quotes). **No shell.** Reject `|`, `>`, `<`, `&&`, `;`, backticks and `$(` with a clear error.
- **Allowlist** for the first argument: `go, cargo, rustc, node, bun, bunx, npm, npx, pnpm, deno, python3, python, uv, pytest, java, javac, gradle, mvn, dotnet, ruby, bundle, elixir, mix, zig, swift, kotlinc, clang, clang++, gcc, g++, make, git`. Anything else → reject.
- `cwd` must be inside the run folder.
- **Environment:** start empty, copy only `PATH, HOME, LANG, TMPDIR, USER, GOPATH, GOCACHE, GOMODCACHE, CARGO_HOME, RUSTUP_HOME`, then add the spec's `env`. Set `CARGO_TERM_COLOR=never`, `NO_COLOR=1`. **Never pass API keys.**
- Timeouts per §8.1; on timeout kill the whole process group.
- Keep the last 64 KB of stdout and stderr.

### 11.4 Test parsers (`toolchain/parsers/`)

Each returns `{ total, passed, failed, skipped, buildFailed, tests: Array<{ name, status, output? }> }`.

- **go-json:** one JSON object per line. Count events with `Action` `"pass"` / `"fail"` / `"skip"` that have a `Test` field **without** `"/"` (top-level tests only). Collect `Output` lines per test (last 40 lines). A package-level fail with "build failed" output → `buildFailed: true`.
- **cargo:** lines matching `^test (\S+) \.\.\. (ok|FAILED|ignored)` (skip doc-tests). Failure output from the `---- name stdout ----` sections.
- **vitest-json:** parse stdout JSON; `testResults[].assertionResults[]` with `status` and `fullName`.
- **pytest:** lines `^(PASSED|FAILED|ERROR) (\S+)` from `-rA` output.
- **exit-code:** `total = 1`, `passed = exitCode === 0 ? 1 : 0`.

**Attribution:** a test belongs to the module whose `testNamePrefix` is a prefix of the test name (for pytest/vitest: whose `testPath` matches the file part). Unattributed tests count in the total but under "other".

### 11.5 Detect toolchains

Run `<bin> --version` (`go version` for Go) for each allowlisted language binary, in parallel, 3 s timeout each. Return `{ name, version, path }` for those that work.

---

## 12. Packer (`core/packer/`)

### 12.1 Input

- Local path, or a GitHub HTTPS URL (`https://github.com/<owner>/<repo>`, optional `.git`). Other URLs: reject in v1.
- URL → `git clone --no-tags <url> runs/<id>/source` (full history — we need it for `git log`).
- Record `headSha` (`git rev-parse HEAD`).

### 12.2 File list

- Git repo → `git ls-files -z` (respects `.gitignore`). Otherwise walk the folder.
- **Always skip:** `node_modules, vendor, dist, build, target, .venv, venv, __pycache__, .git, .tox, .mypy_cache, coverage`; lockfiles (`package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lock, bun.lockb, Cargo.lock, poetry.lock, uv.lock, go.sum`); minified files (`*.min.js`); binary files (a NUL byte in the first 8 KB); images, fonts, archives; files over 1 MB. Every skip goes in `manifest.skipped` with a reason.

### 12.3 Test vs source

A file is a **test** if its path matches any of:
`(^|/)(tests?|spec|specs|__tests__|testdata|test_data|fixtures)/` · `(^|/)test_[^/]+\.py$` · `_test\.(py|go|rs)$` · `\.(test|spec)\.[jt]sx?$` · `(^|/)[^/]*Tests?\.(java|kt|cs)$` · `_spec\.rb$`.
Every other text file is **source** (this includes manifests, configs, README, CHANGELOG, docs).

### 12.4 Prefix layout (byte-exact and deterministic)

```text
SUBMIGRATE ARCHIVE v1 · repo: <slug> @ <headSha> · target: <language>

=== SECTION 1: HUMAN TEST SUITE (BEHAVIORAL INTENT & PRODUCTION EDGE CASES) ===
--- FILE: tests/test_lexer.py (212 lines) ---
<file content>
--- END FILE ---
... (all test files, sorted by path)

=== SECTION 2: COMPLETE ORIGINAL SOURCE REPOSITORY ===
... (all source files, same framing, sorted by path)

=== SECTION 3: GIT COMMIT HISTORY (git log -p, newest first; <k> of <n> commits) ===
commit <sha>
Date: <iso date>

<full commit message>

<diff>
...

=== SECTION 4: TARGET LANGUAGE & FRAMEWORK REFERENCE PACK (<language>) ===
--- FILE: docs_corpus/go.md (…) ---
...
--- FILE: go-stdlib/strings/strings.go (…) ---
...

=== END OF IMMUTABLE REPOSITORY ARCHIVE ===
```

Determinism rules: sort by path (byte order); normalize line endings to `\n`; strip a UTF-8 BOM; **no timestamps, run ids or absolute paths** anywhere in the prefix.

**Section 3 (git history):** `git log -p --no-color --no-ext-diff --date=iso-strict --format="commit %H%nDate: %ad%n%n%B"` with lockfile pathspec excludes. No author names (not needed, saves tokens). Each commit is capped at 40K est. tokens (truncate with `[diff truncated: N more lines]`). Add commits newest → oldest until `historyTokens` is reached.

**Section 4 (reference pack)**, filled in this order until `totalTokens` or `maxBytes` is reached (stop at the first file that doesn't fit):

1. `docs_corpus/<language>.md` (always).
2. Standard-library source, non-test files, from a fixed priority list:
   - **Go** (`$(go env GOROOT)/src/`): errors, fmt, strings, strconv, unicode, unicode/utf8, unicode/utf16, bytes, sort, slices, maps, cmp, iter, math, math/big, encoding/json, reflect, regexp, regexp/syntax, bufio, io, os, testing, container/list.
   - **Rust** (`$(rustc --print sysroot)/lib/rustlib/src/rust/library/`, needs `rustup component add rust-src`): core/src/{str, char, option.rs, result.rs, iter, cmp.rs, fmt, num}, alloc/src/{string.rs, vec, collections, boxed.rs, fmt.rs}, std/src/{collections, io, error.rs}; then `serde` and `serde_json` sources from `~/.cargo/registry/src/*/` if present.
   - **TypeScript:** `node_modules/typescript/lib/lib.es20*.d.ts`.
   - **Python:** stdlib (from `sysconfig.get_paths()["stdlib"]`): json, re, collections, functools, itertools, typing, decimal, numbers, dataclasses, enum, abc, string, unittest.
3. Paths are prefixed by origin (`go-stdlib/…`, `rust-std/…`, `crates/serde_json/…`).

**Budgets** (flags `--budget`, `--history-budget`): `totalTokens` 2,400,000 · `historyTokens` 900,000 · `maxBytes` 20 MiB. The budget is a **cap, not a target** — we never add unrelated material to reach a number. If tests + source alone exceed the budget → error "repo too large for v1".

### 12.5 Token estimate

`estTokens = ceil(bytes / 3.6)` — fast and deterministic, always labelled "est.". After the first Savant call, store `calibration` in `run.json` (estimate vs real `prompt_tokens`).

### 12.6 Cache key

`submigrate-<slug>-<target>-<first 12 hex of sha256(prefix)>`. Same input → same key → cache hits across runs.

---

## 13. Stages in detail

### 13.1 LIFT (`pipeline/lift.ts`)

- **Call:** Savant, purpose `lift`, effort `high`, `max_tokens` 100,000. Task = §14.4 LIFT.
- **Output:** one JSON object = `FeatureIR` fields + a `vectors` array. Code splits vectors into `vectors.json`.
- **Code checks (not the model):** unique module ids, `targetPath`s, `testPath`s and `testNamePrefix`es; every `dependsOn` id exists; DAG has no cycle (Kahn's algorithm); 3–12 modules; 30–60 vectors; every `vector.op` is an operation; no global-type file equals a module file. Then apply the preset merge (§11.2) and compute `waves`.
- **Repair:** on a parse or check failure, one `lift-repair` call (warm) with the error list, asking for the complete corrected JSON. Still failing → stage fails with readable errors.
- **Review mode (`--review`):** after lift, set `awaitingReview`, print the IR path, open `$EDITOR` when in a terminal, and stop. `resume` re-validates the edited IR and continues.
- **Writes:** `ir/feature_ir.json`, `ir/vectors.json`, `ir/lift_raw.md`. **Events:** `savant_call`, `ir_lifted`.

### 13.2 RED (`pipeline/red.ts`)

1. Write preset manifests and fixed helper files (Go guard) into `workspace/`; run `setupCmds`.
2. **Call:** Savant, purpose `red`, effort `high`, `max_tokens` 100,000. Task = §14.4 RED (includes the full IR JSON).
3. Apply FILE blocks (path safety §18). Expected files: every global-type file, every module `targetPath` and `testPath`, plus language glue (e.g. Rust `src/lib.rs`).
4. **Build.** If it fails: `red-heal` call (warm, high) with the build output tail (≤ 12K tokens) → apply FILE blocks → build again. Max 2 heal rounds; then the stage fails.
5. **Run tests** → emit `red_baseline`. Expect `passed = 0` (warn, don't fail, if some pass). Warn if `total < 3 × modules`.
6. Copy `workspace/` to `stubs/`. Write `reports/red.json`.

Print the build and test commands before running them (the user should see what runs on their machine).

### 13.3 LOWER (`pipeline/lower.ts`)

For each wave, in order:

1. Emit `wave_started`. For each module (in parallel, max `workerConcurrency`): status `coding` → build its WorkOrder (§14.6) → run the worker tool loop (max 16 turns). Emit `module_status`, `worker_note`, `oracle_query` / `oracle_answer`, `files_written`.
2. When all workers of the wave are done → **build**.
   - Build fails → map error lines to files with these patterns — Go `^(\./)?(\S+\.go):(\d+):(\d+)`; Rust `-->\s+(\S+\.rs):(\d+):(\d+)`; TypeScript `^(\S+\.tsx?)\((\d+),(\d+)\)`; generic `([\w./-]+\.\w+):(\d+)` — then to modules (by `targetPath`).
   - For each failing module (in parallel): send the errors into the **same** worker conversation (attempt 2). Rebuild.
   - Still failing → Savant `escalation` for that module (§14.4). Rebuild.
   - Still failing → **revert** that module's file from `stubs/`, status `reverted`, continue. (The project must always compile.)
3. **Run tests** → emit `test_progress` with `byModule`. For each module of this wave with failing tests: worker fix turn with failing test names + output (≤ 8K tokens) → if still failing, Savant `escalation` (which may amend that module's test file only if the test contradicts the original behavior, with a citation). Max **2 worker attempts + 1 escalation** per module per wave.
4. Update module statuses and `totals` in `run.json` (checkpoint).

After the last wave: full build + test → `reports/tests-final.json`, `test_progress` with phase `final`.
Failing modules don't block later waves (their files still compile). An escalation for a later module may also fix files of the modules it depends on (they're in its allowed list).

**Cost guard:** before each model call, if run cost > `maxRunUsd` → stop gracefully, status `partial`, explain why.

### 13.4 VERIFY (`pipeline/verify.ts`)

1. **Call:** Savant, purpose `oracles` (warm, high). Task = §14.4 ORACLES (contract + final public API + both toolchains + §8.6 I/O rules). Output FILE blocks: `oracle/submigrate_oracle_source.<ext>` (written to the **run folder**, never into the source repo) and the target oracle at `targetToolchain.oracleFile` (in the workspace).
2. Build the target. If it fails: one `oracle-heal` round for the oracle file only.
3. Run the **source oracle** with `{ iterations: 50, vectors }`; then the **target oracle** the same way. Both must print valid oracle output (§8.6).
4. **Compare** (§13.5) → emit `equivalence_result` (round 0).
5. Mismatches → `mismatch-fix` call (warm, high) with up to 10 mismatches (input, both outputs, diff) + the relevant module files → apply FILE blocks (module files; oracle files only if the answer proves an oracle bug — logged). Rebuild, rerun tests: **if fewer tests pass than before, revert the fix.** Re-verify. Max 2 rounds.
6. Write `reports/equivalence_report.json`.

Note: the source oracle is generated by Savant too. It is tiny, calls the original library's public API directly, and is saved with the report so humans can check it.

### 13.5 Compare rules (`pipeline/compare.ts`)

- `ok` must match.
- Both `ok` → canonical equality: objects by keys (order ignored); arrays in order; numbers equal if both are integers and equal, or `|a − b| ≤ 1e-9 × max(1, |a|, |b|)`; strings exact; missing `value` = `null`.
- Both not `ok` → `errorCategory` must match (unless `--loose-errors`).
- `diff`: JSON paths with both values (max 20 entries).

---

## 14. Prompt contracts (`core/llm/prompts.ts`)

### 14.1 Frozen system prompt (exact text — changing it breaks every cache)

```text
You are SubMigrate's whole-repository analyst. The user message begins with an immutable archive of one software repository: its human-written tests, its complete source, its git history, and reference material for a target language. After the archive comes a CURRENT TASK. Do only that task. Ground every claim in the archive and cite evidence as file:line, test name, or commit hash. When the task asks for JSON, output exactly one JSON object inside a single json code fence. When the task asks for files, output only FILE blocks in the exact format the task gives. Never invent APIs that are not in the archive or in the target language's standard library.
```

### 14.2 FILE block format

```text
=== FILE: path/relative/to/workspace.ext ===
<entire file content>
=== END FILE ===
```

Parser rules: whole files only (no diffs). Path must be relative, without `..`, without a leading `/`, without backslashes. Content between the two marker lines is kept exactly; a trailing newline is added if missing. If the content is wrapped in a single code fence, strip the fence. Text outside blocks is ignored (but saved in the call record). Duplicate paths → last wins + warning.

### 14.3 JSON extraction

Take the content of the first `json` code fence; if there is none, take the text from the first `{` to the last `}`. Parse it, then validate with zod. On failure, the repair call receives the parse/validation errors.

### 14.4 Task templates

Placeholders are in `<angle brackets>`. Each task starts with `TASK: <NAME>`.

**LIFT**

```text
TASK: LIFT
Plan the migration of the repository in the archive from <sourceLanguage> to <targetLanguage><framework>.
Do not write implementation code yet. Output ONE JSON object with this shape:
<compact TypeScript description of FeatureIR (minus waves) plus "vectors": Vector[]>

Toolchain facts (we will use exactly these; design files to fit them):
<preset summary: layout rules, build/test commands, stub body, test guard rule — or "no preset: propose sourceToolchain and targetToolchain">
Host toolchains available: <detected list>

Rules:
1. 3–12 modules. Each module = one target source file + one test file. Group small source files together.
2. publicSignatures are exact, compilable <targetLanguage> declarations. Shared types go in globalTypes.
3. dependsOn forms a DAG (no cycles). Leaf modules have dependsOn = [].
4. testNamePrefix is unique per module; every test in that module's test file will start with it.
5. Use SECTION 1 (human tests) to find the behaviors that matter. List them in edgeCasesFromHumanTests with references.
6. Use SECTION 3 (git history) to find past bugs and regressions. List them in gitHistoryHazards with commit hashes.
7. List source behaviors that no human test covers in untestedDarkBehaviors (per module) and darkCode (global).
8. equivalenceContract: 1–4 public operations that cover the library's main behavior, with JSON-serializable args and results. Define errorCategories and how each side maps its errors to them.
9. vectors: 30–60 inputs, WITHOUT expected outputs. Cover normal cases, every listed edge case and hazard, and error cases. Prefer inputs taken from the human tests and set ref to the test they come from.
```

**LIFT-REPAIR** — "Your JSON failed validation: <errors>. Output the complete corrected JSON object (same shape)."

**RED**

```text
TASK: RED BASELINE
Approved blueprint (feature_ir.json):
<IR JSON>

Write the target project skeleton and its tests. Output FILE blocks only. Write exactly these files:
<list: global type files, each module targetPath and testPath, language glue files>

Rules:
1. Every publicSignature exists exactly as written. Function bodies are stubs: <stubBody>.
2. Shared types are complete (fields, enums, error types) — they are NOT stubs.
3. Tests use only <test framework> and the standard library. No network, no files, no randomness, no sleeps.
4. 5–15 tests per module. Every test name starts with the module's testNamePrefix. Each test checks one behavior from behavioralRules, edgeCasesFromHumanTests or gitHistoryHazards; put the reference in a comment above the test.
5. Expected values must come from the human tests or the original source in the archive. Never guess. If unsure, leave that case out.
6. <Go only> The first line of every test function is: defer submigrateGuard(t). The guard file already exists; don't write it.
7. The project must compile with: <buildCmd>.
```

**RED-HEAL** — "The build failed with this output: <tail>. Return FILE blocks only for files that need changes, complete. Keep every signature from the blueprint."

**ORACLE** (worker question)

```text
TASK: ORACLE QUESTION
A coder implementing module "<id>" (<targetPath>) in <targetLanguage> asks:
<question>
Answer from the archive. Name the functions, files (file:line), tests or commits that prove your answer. If the archive doesn't contain the answer, say "not in archive". Max 200 words. No code longer than 15 lines.
```

**CHAT** (human question) — same as ORACLE but "A developer reviewing this migration asks:" and the last 6 Q&A pairs appended for context. Max 300 words.

**ESCALATION**

```text
TASK: ESCALATION FIX
Module "<id>" still fails after 2 worker attempts.
Failure output:
<tail, ≤ 12K tokens>
Blueprint entry:
<module JSON>
Current files:
<FILE blocks: module file, its test file, shared type files, files of dependsOn modules>

Find the real cause using the whole archive. Return complete corrected files as FILE blocks.
You may change: <allowed list = module file + dependsOn module files>.
You may change <testPath> ONLY if a test contradicts the original behavior in the archive. Then also output one line per change:
TEST_AMENDMENT: <testPath>: <reason with file:line or test reference>
```

**ORACLES** — "Write two programs following this I/O contract: <§8.6 text>. Source program (<sourceLanguage>, file oracle/submigrate_oracle_source.<ext>, run as <oracleCmd> with <env>) calls the ORIGINAL library: <operations.sourceCall>. Target program (<targetLanguage>, file <oracleFile>) calls the migrated package: <operations.targetCall>. Map errors to these categories: <errorCategories + errorMapping>. Time only the vector loop with a monotonic clock. Print nothing else to stdout. Output FILE blocks only." Plus the final public API (all signatures + shared types).

**MISMATCH-FIX** — "These vectors produce different results in the original and the migrated code: <up to 10 × { input, source output, target output, diff }>. The original is the ground truth. Current files: <FILE blocks>. Find the cause using the archive and return corrected files as FILE blocks. You may change: <module files>. Change an oracle file only if you can show it is the oracle that's wrong."

### 14.5 Worker system prompt

```text
You are a senior <targetLanguage> engineer on a migration team. You implement ONE module of a codebase that is being migrated from <sourceLanguage> to <targetLanguage>.

Rules:
- Write idiomatic <targetLanguage>. Keep every public signature in your work order exactly as written.
- You may only write the files listed under "You may write". Never edit tests, manifests or shared type files.
- Use read_file to read dependency modules and the original source files.
- When you are unsure about behavior outside your file — callers, shared state, why an odd check exists, what a human test expects — call query_global_oracle. It can see the entire original repository, all its tests and its full git history. If your work order lists edge cases or git hazards, ask at least one question to confirm them before you finish.
- Write the complete file with write_file (no partial edits).
- Then reply with 1–3 sentences starting with "DONE:".
- Don't try to run builds. The orchestrator builds and tests after your turn and will send you any errors.
```

### 14.6 Work order template

```text
# Work order: module <id> — <title> (wave <n>)

## Goal
Implement <targetPath> so the tests in <testPath> pass and behavior matches the original <sourceFiles>.

## You may write
- <targetPath>

## Public API (locked — keep exactly)
<publicSignatures>

## Shared types (locked)
<all globalTypes definitions>

## Behavior rules
<behavioralRules>

## Edge cases from human tests
<edgeCasesFromHumanTests>

## Git history hazards
<gitHistoryHazards>

## Untested behaviors to preserve
<untestedDarkBehaviors>

## Cross-language notes
<crossLanguageShiftNotes>

## Dependencies (already implemented — read them with read_file)
- <dep id>: <dep targetPath> — <dep publicSignatures>

## Current stub
<file content>

## Tests you must pass (read-only)
<test file content>

## Original source
<source file contents if ≤ 12K est. tokens; otherwise the paths, plus: "use read_file with the source/ prefix, or ask the oracle">
```

Target size ~5K tokens; hard cap 20K. Over the cap: drop the original source first, then replace the test file with the list of test names.

---

## 15. CLI (`apps/cli`)

Binary name `submigrate` (dev: `bun run submigrate <cmd>`).

| Command | What it does |
|---|---|
| `ping` | Calls Savant and the configured worker with a tiny prompt; prints model, reply, usage, TTFT. |
| `toolchains` | Lists detected compilers/runtimes with versions. |
| `run [input] --to <lang> [--framework x] [--worker kind[:model]] [--review] [--budget N] [--history-budget N] [--loose-errors]` | Creates a run and executes all stages. |
| `pack <input> --to <lang> [--budget N] [--history-budget N]` | Creates a run and runs Stage 0 only. |
| `lift <runId>` · `red <runId>` · `lower <runId>` · `verify <runId>` | Run one stage of an existing run (`--force` to redo). |
| `resume <runId>` | Continue from the first unfinished stage. |
| `status [runId]` | Show a run's stages, modules and totals (latest run if omitted). |
| `ask <runId> "<question>"` | One question to Savant using the run's cached archive. |
| `chat <runId>` | Interactive question loop with Savant (Ctrl-D to quit). |
| `export <runId> --out <dir>` | Copy workspace, IR, reports, events, call records and manifest (**not** `prefix.txt`, **not** `source/`). |
| `studio [--run <runId>] [--port 8765]` | Start the web Studio on 127.0.0.1. |

**Global flags:** `--runs-dir <dir>`, `--json` (NDJSON events on stdout; everything else on stderr), `--yes` (never prompt), `--quiet`, `--verbose`.

**Exit codes:** `0` success (for `run`: all green and 100% parity) · `1` error · `2` finished but partial (not all green or parity < 100%) · `3` bad input or config.

**Interactive wizard:** if `run` is missing its input or `--to`, stdin is a terminal and `--yes` isn't set → ask for repo (text), target (select: Go, Rust, TypeScript, Python, Other…), worker (select from available), review mode (yes/no). Uses `@clack/prompts`.

**Live renderer** (pretty mode, one line per important event; colors via `picocolors`):

```text
▸ PACK    2.31M tok est · 1,243 files · 412/1,031 commits · key submigrate-jmespath-py-go-a1b2c3d4e5f6
▸ LIFT    Savant (cold) 2,287,114 tok · 0% cached · $0.23 · 148 s → 7 modules · 3 waves · 48 vectors
▸ RED     build ok · 0/71 tests passing
▸ WAVE 0  lexer, types
  ⇢ lexer asks Savant: "Does any caller rely on Token.end being exclusive?"
  ⇠ Savant 96.8% cached · $0.03 · 9.2 s: "Yes — parser.py:211 slices expression[start:end] …"
▸ TESTS   19/71 → 44/71 → 71/71 GREEN
▸ VERIFY  48/48 parity · python 812 ms vs go 31 ms (in-process, 50 iterations) · 26.2× faster
▸ DONE    Savant $0.61 · warm cache hit 96.4% · workers $1.84
```

(The numbers above only show the format. Real runs print real numbers.)

---

## 16. Server and API (`apps/server`)

- Hono app. **Binds 127.0.0.1 only.** Default port 8765. Serves `apps/studio/dist` at `/`.
- Rejects requests whose `Origin` header is not `http://127.0.0.1:<port>` or `http://localhost:<port>` (CSRF guard).
- Errors: JSON `{ "error": { "code": "...", "message": "..." } }` with a proper HTTP status.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /api/health` | | `{ ok: true, version }` |
| `GET /api/toolchains` | | `DetectedToolchain[]` |
| `GET /api/workers` | | available worker kinds and models (never keys) |
| `GET /api/runs` | | `RunSummary[]` (newest first) |
| `POST /api/runs` | `{ input, to, framework?, worker?, review? }` | `{ runId }` — starts `runPipeline` in the server process |
| `GET /api/runs/:id` | | `RunState` |
| `GET /api/runs/:id/events` | `?from=<seq>` | **SSE**: past events from `seq`, then live ones |
| `GET /api/runs/:id/replay` | `?speed=5` | **SSE** replay of events.jsonl, gaps ÷ speed (max gap 2 s) — SHOULD |
| `GET /api/runs/:id/ir` | | `FeatureIR` + vectors |
| `PUT /api/runs/:id/ir` | FeatureIR | only while `awaitingReview` — COULD |
| `POST /api/runs/:id/resume` | | `{ ok }` |
| `POST /api/runs/:id/oracle` | `{ question }` | `OracleAnswer` (also emitted as events) |
| `GET /api/runs/:id/tree` | `?side=source\|target` | file list |
| `GET /api/runs/:id/file` | `?side=…&path=…` | file text (path-safe) |
| `POST /api/runs/:id/verify` | | `{ ok }` — SHOULD |
| `POST /api/runs/:id/modules/:mid/remigrate` | `{ instructions }` | LATER |
| `GET /api/runs/:id/export.zip` | | zip via `fflate` — COULD |

**SSE format:** each message has `id: <seq>`, `event: <type>`, `data: <RunEvent JSON>`. Honour `Last-Event-ID` on reconnect. Runs started by **this** server use the in-memory EventBus; runs started from the CLI are followed by **tailing** `events.jsonl` (check every 500 ms).

---

## 17. Studio UI (`apps/studio`)

### 17.1 Layout (≥ 1280 px wide, dark theme)

```text
┌ Header: SubMigrate · run picker · FIXTURE badge (if fixture) · [New migration] ──────────────┐
├ KPI bar: Context packed │ Cache hit (warm) │ Native tests │ Parity │ Speedup │ Savant $ ───────┤
├───────────── DAG: waves as columns, module cards ───────────────┬── Savant 4M Oracle ────────┤
│                                                                  │ feed: worker Q&A cards     │
│                                                                  │ chat input (ask Savant)    │
├──── Bottom tabs: Terminal │ Equivalence │ Code (source ↔ target) │ IR ───────────────────────┤
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 17.2 Panels

1. **New migration dialog** (MUST): repo path/URL, target select (Go, Rust, TypeScript, Python, Other + free text), worker select (from `/api/workers`), review toggle; shows detected toolchains with ✓/✗; button starts the run.
2. **KPI bar** (MUST), formulas:
   - **Context packed** = latest real `savant_call.promptTokens`; before any call, `context_packed.estTokens` with "est.".
   - **Cache hit (warm)** = `warmCachedTokens ÷ warmPromptTokens`.
   - **Native tests** = latest `test_progress` `passed / total` (red → green).
   - **Parity** = latest `equivalence_result` `matched / vectors` and %.
   - **Speedup** = `speedupX` + "×"; tooltip: both ms values + "in-process timing".
   - **Savant $** = `totals.savant.costUsd` (2 decimals); tooltip: worker cost.
3. **DAG** (MUST): one column per wave; each card shows id, title, status pill (pending grey · coding blue · oracle purple · healing amber · escalated orange · green · failed red · reverted dark red) and that module's tests passed/total. Clicking a card opens the Code tab on that module.
4. **Oracle feed + chat** (MUST): cards with the asker (module id or "you"), question, answer (code spans and line breaks), meta line "96.8% cached · $0.03 · 9.2 s". Chat input at the bottom → `POST /oracle`.
5. **Terminal** (MUST): stage lines, latest build/test output tails, `log` events; auto-scroll.
6. **Equivalence** (MUST): parity summary + vectors table (id, op, short args, ✓/✗); clicking a row shows both outputs and the diff.
7. **Code** (SHOULD): original source file(s) of the module on the left, target file on the right; monospace; syntax highlighting SHOULD (highlight.js).
8. **IR** (SHOULD): read-only view of the module's spec; edit + approve while `awaitingReview` (COULD).
9. **Replay** (SHOULD): toolbar Live · Replay 1× · 5× · 20×.

### 17.3 State

All UI state comes from events through one **pure reducer** in `packages/schemas/src/view.ts`: `reduce(state: ViewState, e: RunEvent): ViewState`. The CLI renderer and the Studio both use it, so the numbers always agree. The Studio imports only `packages/schemas` (never `core`).

### 17.4 Look

Dark background (~`#0b0d12`), one accent colour, big monospace KPI numbers, no external fonts or CDNs (works offline). Animations short (≤ 200 ms) and only on status changes.

---

## 18. Security and safety

- Never commit `.env`. `.env.example` lists names only.
- **Never log, print, store or send API keys** — not in events, call records, errors, or `run.json`. `util/redact.ts` masks anything that looks like a key in error messages.
- Child processes get a minimal environment without keys (§11.3). Only allowlisted programs run; no shell; `cwd` inside the run folder; timeouts; kill the process tree.
- Generated code runs on the user's machine: the CLI prints each build/test command before it runs; the Studio shows them in the Terminal panel.
- **Path safety** for FILE blocks and the file API: resolve the path, require it to stay inside the allowed root, and refuse symlinks that point outside it.
- Server binds 127.0.0.1 only and checks `Origin`.
- v1 clones only `https://github.com/...` URLs.

---

## 19. Configuration (environment variables)

Bun loads `.env` automatically. Only apps read these; core receives a `Config`.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `SUBQ_API_KEY` | yes | — | SubQ API key |
| `SUBQ_BASE_URL` | no | `https://api.subq.ai/v1` | |
| `SUBQ_MODEL` | no | `subq-savant-1.4` | |
| `SUBQ_INPUT_TPM` | no | `5000000` | rate limit (input tokens per minute) |
| `SUBQ_MAX_CONCURRENT` | no | `1` | parallel Savant calls |
| `SUBQ_STREAM` | no | `true` | streaming on/off |
| `ANTHROPIC_API_KEY` | no | — | Claude worker (or use `ant auth login`) |
| `CLAUDE_MODEL` / `CLAUDE_EFFORT` | no | `claude-opus-5-5` / `high` | |
| `OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_BASE_URL` | no | — | OpenAI worker |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | no | — | Gemini worker |
| `SUBMIGRATE_WORKER` | no | `auto` | `auto` · `claude` · `openai` · `gemini` · `savant-low` |
| `SUBMIGRATE_WORKER_CONCURRENCY` | no | `4` | |
| `SUBMIGRATE_RUNS_DIR` | no | `./runs` | |
| `SUBMIGRATE_BUDGET_TOKENS` / `SUBMIGRATE_HISTORY_TOKENS` | no | `2400000` / `900000` | pack budgets |
| `SUBMIGRATE_MAX_RUN_USD` | no | `10` | cost guard per run |
| `SUBMIGRATE_PORT` | no | `8765` | Studio port |

---

## 20. Definition of done (contest)

- [ ] `bun install && bun run typecheck && bun test` all pass.
- [ ] `bun run submigrate ping` shows real Savant and worker replies with usage.
- [ ] `examples/jmespath-py-go/` holds a real run: real `prompt_tokens` ≥ 1.5M, warm cache hit ≥ 90%, final native tests (N/N or an honest number), equivalence report with parity and in-process speedup.
- [ ] `cd examples/jmespath-py-go/workspace && go test ./...` passes on a machine with Go.
- [ ] The Studio shows that run (live or replay): DAG, oracle Q&A, tests, parity.
- [ ] README has the mandatory Savant section, a real-numbers table and a per-section token breakdown.
- [ ] No secrets anywhere in git history.

---

## 21. LATER (after the contest)

- **Desktop app:** Electron; the main process hosts core + server; the renderer loads the Studio.
- Files API fallback for requests above 22 MiB.
- Docker runner for untrusted repos.
- "Golden" tests whose expected values come from running the source oracle (not from the model).
- IR editing and module re-migration in the Studio.
- More presets (Java, Kotlin, C#), oracle batching if skipped, `bun build --compile` binary releases.
