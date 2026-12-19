# SubMigrate — Build Plan (v1)

> **For humans and AI agents.** Read [SPEC.md](SPEC.md) first: it says *what* to build. This file says *in what order*, *which files*, and *how to prove each step works*.
> Date: Sat 19 Dec 2026. Contest deadline 13:29 IST — **submit by 13:10 IST**.

---

## 0. Rules for AI agents (read before every milestone)

1. **Go in order.** Don't start a milestone until the previous checkpoint gate passes. (Only exception: Track B, §2.)
2. **Read before you write.** Each step names the SPEC sections it implements. Read them first.
3. **Core stays Node-compatible.** No `Bun.*` in `packages/core`. Only apps read `process.env`. (SPEC D2, §6.2)
4. **Secrets.** Never print, log, store or commit API keys. Never read the contents of `.env` — check keys by running `bun run submigrate ping`. Never commit `.env` or `runs/`.
5. **No fake results.** There is no fake mode in the CLI. Unit tests inject fakes; the Studio uses `fixtures/demo-run` (marked FIXTURE). Real runs show real numbers, even when they're not pretty.
6. **After every step:** `bun run typecheck && bun test`. Fix failures before moving on.
7. **Commit when a gate passes** (if the human allowed commits this session): `git add -A && git commit -m "M<n>: <summary>"`.
8. **Time-box.** If a step takes more than 1.5× its estimate, stop and apply the cut rules (§5). Don't polish.
9. **Unclear spec?** Pick the simplest option that keeps the contracts in SPEC §8, write one line in `docs/DECISIONS.md`, continue.
10. **Contracts are frozen after M0.** Changes to `packages/schemas` must be additive (new optional fields only) — Track B depends on them.
11. **Claude SDK code:** load the `claude-api` skill first and follow its TypeScript files. Don't guess SDK names.
12. **Money.** Each real run costs a few dollars (Savant ≈ $0.25 per cold call, ≈ $0.03 per warm call; Opus workers more). Stop and ask the human if a single run exceeds $10 or total spend today exceeds $40.
13. **Long commands** (real runs take minutes): run them with a long timeout or in the background and read their output file; don't start the same run twice.

---

## 1. Timeline (IST)

| Time | Track A — core + CLI (main agent) | Track B — server + Studio (second agent) | Human |
|---|---|---|---|
| 09:55–10:10 | **M0** bootstrap, contracts, providers, `ping`, fixture | — | Put keys in `.env`; say which worker to use |
| 10:10–10:30 | **M1** packer + toolchains (on jmespath.py) | **B1** server + Studio shell on the fixture | Glance at pack numbers |
| 10:30–11:00 | **M2** lift + red (first real Savant calls) | **B2** KPI bar, DAG, oracle feed, terminal | — |
| 11:00–11:35 | **M3** lower (workers + oracle + self-heal) | **B3** equivalence tab, chat, new-migration dialog, replay | — |
| 11:35–11:55 | **M4** verify (equivalence + speedup) | **B4** test against real run folders | — |
| 11:55–12:25 | **M6** fresh flagship run, export, second pair if green by 12:05 | polish + bug fixes only | Start reviewing README draft |
| **12:25** | **FEATURE FREEZE** | | |
| 12:25–13:10 | **M7** README, examples, secret check | — | Create public repo, record video, X post, form |

Milestone numbers match `submigrate.md`: **M5 = the Studio**, built as Track B.

---

## 2. Tracks and their contract

- **Track A** builds `packages/schemas`, `packages/core`, `apps/cli` (M0–M4, M6, M7).
- **Track B** builds `apps/server` and `apps/studio` (M5), starting right after the M0 gate.
- **Contract between them:** `packages/schemas` (frozen at the end of M0; additive changes only), the core public API (SPEC §6.3), and `fixtures/demo-run/`.
- Track B may add **new** files under `apps/cli/src/commands/studio.ts` to register the `studio` command, and nothing else in Track A's folders. Cross-track requests go in `docs/DECISIONS.md`.

---

## 3. Before you start

**Human:**
- Create `.env` in the repo root with `SUBQ_API_KEY=…` and one worker credential: `ANTHROPIC_API_KEY=…` (or run `ant auth login` in your own terminal), or `OPENAI_API_KEY` + `OPENAI_MODEL`. Without a worker key the app falls back to `savant-low`.
- Tell the agent whether it may commit on `main` (or should branch first).

**Machine** (verified 09:13–09:27 IST): Bun 1.4.2 · Node 26.15.1 · Go 1.27.5 · Cargo 1.96.1 · Python 3.15.3 · uv 0.14.0 · gh 2.108.0.
Only needed for the Rust pair: `rustup component list --installed | grep rust-src` (if missing: `rustup component add rust-src`).

---

## 4. Milestones

### M0 — Bootstrap, contracts, providers (15 min, Track A)

**Goal:** project skeleton, every shared type, and real calls to Savant and the worker.

**Steps**

0.1 **Root files** — `package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `docs/DECISIONS.md`, `docs/API_NOTES.md` (headers only).

`package.json` (root):
```json
{
  "name": "submigrate",
  "private": true,
  "type": "module",
  "workspaces": ["packages/*", "apps/*"],
  "scripts": {
    "submigrate": "bun apps/cli/src/index.ts",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "test": "bun test",
    "studio:build": "bun build apps/studio/src/main.tsx --outdir apps/studio/dist --minify && cp apps/studio/index.html apps/studio/src/styles.css apps/studio/dist/",
    "studio": "bun apps/cli/src/index.ts studio"
  }
}
```

Workspace packages: `@submigrate/schemas` (dep: `zod`), `@submigrate/core` (deps: `openai`, `@anthropic-ai/sdk`, `zod`), `@submigrate/cli` (deps: `commander`, `@clack/prompts`, `picocolors`), `@submigrate/server` (deps: `hono`, `fflate`), `@submigrate/studio` (deps: `react`, `react-dom`). Root dev deps: `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/bun`. Install with `bun add` inside each workspace folder.

`tsconfig.json`: `strict: true`, `noUncheckedIndexedAccess: true`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `target: "ES2023"`, `jsx: "react-jsx"`, `skipLibCheck: true`, `include: ["packages/*/src", "packages/*/test", "apps/*/src"]`.

`.gitignore`: `node_modules/ runs/ .env dist/ apps/studio/dist/ *.log .DS_Store`.
`.env.example`: every variable name from SPEC §19 with an empty value.

0.2 **Schemas** — `packages/schemas/src/index.ts`: zod schemas + inferred types for everything in SPEC §8 (Config parts that are serializable, RunState, PackManifest, ToolchainSpec, SourceToolchain, FeatureIR, ModuleSpec, EquivalenceContract, Vector, OracleResult, EquivalenceReport, SavantUsage, SavantCallRecord, WorkOrder, RunEvent as a discriminated union on `type` with every payload from SPEC §8.10).
`packages/schemas/src/view.ts`: `ViewState` + `initialView()` + `reduce(state, event)` handling every event type (SPEC §17.2 formulas for KPIs).
Tests `packages/schemas/test/schemas.test.ts`: parse one valid sample of each type; reject one invalid sample; reducer folds a short event list into the expected KPIs.

0.3 **Core basics** — `packages/core/src/`:
- `config.ts`: `loadConfig(env)` per SPEC §8.1/§19; worker auto-pick per D6; secrets kept in a non-serialized field.
- `util/hash.ts` (sha256 hex), `util/paths.ts` (`safeJoin(root, rel)` throws on escape), `util/redact.ts`, `util/cost.ts` (SPEC §9.2), `util/proc.ts` (`runCmd` per SPEC §11.3: argv split, no shell, allowlist, minimal env, timeout + kill process group).
- `events.ts`: `EventBus` (next `seq`, append a line to `events.jsonl` with `fs.promises.appendFile`, notify subscribers, `readAll(fromSeq)`).
- `run.ts`: `createRun` (runId format SPEC §7, folders, `run.json` with all stages `pending`), `openRun`, `saveState` (write to a temp file, then rename), `listRuns`.

0.4 **Savant** — `providers/ratelimit.ts` (token bucket + semaphore, SPEC §9.3) and `providers/savant.ts`: `SavantClient.call({ purpose, prefix?, taskText, effort, maxTokens, cacheKey? })` per SPEC §9 — streaming and non-streaming paths, retries, TTFT, usage mapping, cost, call record, `savant_call` + `totals` events. `ping()` sends a tiny prompt with no prefix.

0.5 **Workers** — `providers/workers/claude.ts` (**load the claude-api skill first**; SPEC §10.2), `providers/workers/openai.ts` (OpenAI / Gemini / savant-low; SPEC §10.3), `providers/workers/index.ts` (`createWorker(cfg)`). Tools come later (M3); for now `ping` sends one message with no tools.

0.6 **Toolchain detection** — `toolchain/detect.ts` (SPEC §11.5).

0.7 **CLI skeleton** — `apps/cli/src/index.ts` with commander: `ping`, `toolchains` working; every other command from SPEC §15 registered but prints "not implemented yet" and exits 1. Reads `process.env`, calls `loadConfig`.

0.8 **Fixture for Track B** — `fixtures/demo-run/`, hand-written, realistic and **clearly fake**:
- `run.json` with `"fixture": true` and runId `demo-run` (same as the folder name).
- `events.jsonl` with ~80 events telling one full story: pack → lift (5 modules, 3 waves) → red 0/40 → waves with oracle Q&A, one healing, one escalation → 40/40 → equivalence 36/36. Use every event type at least once. Realistic gaps between `ts` values (total ~6 minutes) so replay looks right.
- `ir/feature_ir.json` + `ir/vectors.json` that validate against the schemas.
- `workspace/` with 2–3 small Go files and `source/` with 2 matching Python files.
- `reports/equivalence_report.json`.
- A test that validates every fixture file against the schemas.

0.9 **Unit tests** — `packages/core/test/`: `proc.test.ts` (allowlist rejects `rm`; `a | b` rejected; timeout kills `sleep`-like process — use `bun -e "setTimeout(()=>{},10000)"` with a 300 ms timeout; env has no `SUBQ_API_KEY`), `paths.test.ts`, `cost.test.ts`, `events.test.ts` (seq increments, file lines parse), `ratelimit.test.ts` (fake clock).

**✅ Gate M0**
```bash
bun install
bun run typecheck                 # exit 0
bun test                          # all pass
bun run submigrate toolchains     # lists at least go, cargo, python3, bun, node with versions
bun run submigrate ping           # Savant: model, reply, usage (prompt/cached/completion/reasoning), TTFT, cost
                                  # Worker: label, reply, usage
```
Then write the answers to SPEC §9.6 items 1–5 into `docs/API_NOTES.md` (what the real API returned). If streaming returned no usage, set `SUBQ_STREAM=false` in `.env.example`'s comment and use non-streaming.
Commit: `M0: bootstrap, contracts, providers, ping, fixture`.

---

### M1 — Packer + toolchains (20 min, Track A)

**Goal:** build the real 1.5M–3.0M token archive for jmespath.py, and know how to build/test Go and Rust projects.

**Steps**

1.1 **Packer** (SPEC §12) — `packer/walk.ts` (git ls-files / folder walk, skips, binary check), `packer/classify.ts` (test vs source), `packer/git.ts` (clone for URLs, `headSha`, history with per-commit cap and budget), `packer/reference.ts` (docs_corpus + stdlib priority lists per language), `packer/pack.ts` (assemble the four sections byte-exactly, estimates, manifest, cache key, write `pack/prefix.txt` + `pack/manifest.json`, emit `context_packed`, mark stage done).

1.2 **Idiom sheets** — write `docs_corpus/go.md` and `docs_corpus/rust.md` (150–300 lines each): package layout, naming, error handling, JSON (`encoding/json` / `serde_json`), testing conventions, common pitfalls when coming from Python (nil vs empty slices, integer vs float, map ordering, string vs bytes/runes, ownership/borrowing for Rust). `typescript.md` and `python.md` are SHOULD (shorter).

1.3 **Toolchains** (SPEC §11) — `toolchain/presets.ts` (Go and Rust MUST, exactly as the SPEC table; TypeScript and Python SHOULD), `toolchain/runner.ts` (`writeManifests`, `setup`, `build`, `runTests` → parsed `TestSummary`, `runOracle(cmd, input)`), parsers `go-json.ts`, `cargo.ts`, `exit-code.ts` (MUST), `vitest-json.ts`, `pytest.ts` (SHOULD).

1.4 **Real parser fixtures** — in a temp folder, create a tiny Go module with 3 tests (one passes, one fails, one calls a function that panics, all starting with `defer submigrateGuard(t)`) and save the real `go test -count=1 -json ./...` output to `packages/core/test/fixtures/go-test.jsonl`. Do the same for Cargo (`cargo-test.txt`). Parser tests must report 3 tests with the right statuses (the panic test is a **fail**, and the other two still report).

1.5 **CLI** — `pack <input> --to <lang> [--budget] [--history-budget]`: creates a run, runs pack, prints a table (section · files · est. tokens · bytes), the cache key and the run id.

1.6 **Run it** on the flagship:
```bash
bun run submigrate pack https://github.com/jmespath/jmespath.py --to go
```

**✅ Gate M1**
- The table shows 4 sections. **Total est. between 1.5M and 3.0M tokens. Bytes < 20 MiB. `overBudget: false`.**
- Packing the same input twice gives the **same `cacheKey` and `prefixSha256`** (also a unit test on a tiny repo made in a temp dir with `git init` and 2 commits).
- Parser tests pass on the real captured outputs.
- If the total is under 1.5M: raise `--budget` or extend the Go stdlib priority list with more relevant packages. Never add unrelated material. Write the final per-section breakdown into `docs/API_NOTES.md` (the README will quote it).

Commit: `M1: packer, presets, runner, parsers`.

---

### M2 — Lift + Red (30 min, Track A)

**Goal:** first real Savant calls: the Feature IR, then a compiling project with 0/N tests passing.

**Steps**

2.1 `llm/fileblocks.ts` (SPEC §14.2) + tests: two files; fenced content stripped; `../x`, `/abs` and `a\b` rejected; duplicate path → last wins.
`llm/json.ts` (SPEC §14.3) + tests: fenced JSON, bare JSON with prose around it, invalid JSON error message.

2.2 `llm/prompts.ts` — `SYSTEM_PROMPT` (**exact** text of SPEC §14.1, never built dynamically) and builders: `liftTask`, `liftRepairTask`, `redTask`, `redHealTask`, `oracleTask`, `chatTask`, `escalationTask`, `oraclesTask`, `oracleHealTask`, `mismatchFixTask`, `workerSystem`, `workOrderText` (SPEC §14.4–14.6). Snapshot tests for two builders.

2.3 `pipeline/dag.ts` — `validateModules(ir)` + `computeWaves(modules)` + tests (cycle detected, unknown dependency, correct wave order).

2.4 `pipeline/lift.ts` — SPEC §13.1 including code checks, preset merge (SPEC §11.2), one repair call, review mode.

2.5 `pipeline/red.ts` — SPEC §13.2 including heal rounds, `red_baseline`, `stubs/` snapshot.

2.6 **CLI** — `lift <runId>`, `red <runId>`, `resume <runId>`, `status [runId]`, and `run` (for now pack → lift → red), `--review`. Add the live renderer (`apps/cli/src/render.ts`) using the shared reducer: one line per important event (SPEC §15 format).

2.7 **Run it** on the M1 run:
```bash
bun run submigrate lift <runId>
bun run submigrate red <runId>
```

**✅ Gate M2**
- `ir/feature_ir.json` validates; 3–12 modules; waves computed; `vectors.json` has 30–60 vectors.
- The lift call record shows **real `promptTokens ≥ 1,500,000`**.
- RED: build exit code 0; tests ran; `red_baseline.passed == 0` (or a logged warning); `total ≥ 3 × modules`.
- **Cache check:** the red call (2nd prefix call) has `cachedTokens ÷ promptTokens ≥ 0.9`. If not: compare the first bytes of both request bodies — the cause is almost always something non-deterministic before or inside the prefix. Fix it. If the cache still doesn't hit, write that in `API_NOTES.md` and continue (warm calls are still cheap) — don't block the pipeline.
- Write cold/warm TTFT + duration and the TPM observation (SPEC §9.6 items 6–7) into `API_NOTES.md`.

Commit: `M2: lift and red baseline`.

---

### M3 — Lower: workers + oracle + self-heal (35 min, Track A)

**Goal:** coder workers implement every module, asking Savant when needed, until tests are green.

**Steps**

3.1 `pipeline/workorder.ts` — SPEC §14.6 with size caps + tests (all sections present; over-cap drops original source first).

3.2 **Oracle** — `askOracle(run, q)` in core: warm Savant call, purpose `oracle` (or `chat` for humans), effort `low`, `max_tokens` 8000; emits `oracle_query` / `oracle_answer`; enforces per-worker and per-run caps (SPEC §8.1). Batching (SPEC §9.5) = SHOULD, skip now.

3.3 **Worker tools** — `providers/workers/tools.ts`: `read_file`, `write_file` (allowlist), `list_files`, `query_global_oracle` (SPEC §10.4). Validate inputs with zod; emit `files_written`; write transcripts to `workers/<moduleId>.jsonl`. Wire tools into both worker clients' tool loops.

3.4 `pipeline/lower.ts` — SPEC §13.3: waves; parallel limit; build after each wave; error → file → module mapping; worker fix turn in the same conversation; Savant escalation; revert to stub; tests with attribution; `test_progress`; module statuses; checkpoint after each wave; skip already-green modules on resume; final build + test; cost guard.

3.5 **CLI** — `lower <runId>`, `ask <runId> "<q>"`, `chat <runId>` (readline loop), renderer lines for waves, oracle Q&A, tests.

3.6 **Run it:**
```bash
bun run submigrate lower <runId>
```

**✅ Gate M3**
- Every wave processed; final test summary printed; running `go test ./...` yourself in `runs/<runId>/workspace` gives the same pass count.
- At least one `oracle_query`/`oracle_answer` pair exists, and its Savant call shows ≥ 90% cached.
- `run.json` module statuses are correct; running `lower <runId>` again finishes fast (green modules skipped).
- **Target N/N.** If it's not N/N, continue to M4 anyway — the numbers stay honest.

Commit: `M3: parallel workers, oracle, self-heal`.

---

### M4 — Verify: equivalence + speedup (20 min, Track A)

**Goal:** prove the new code matches the old code on real inputs, and measure speed honestly.

**Steps**

4.1 `pipeline/compare.ts` — SPEC §13.5 + tests: key order ignored; `1` equals `1.0`; nested diff paths; error categories; `--loose-errors`.

4.2 `pipeline/verify.ts` — SPEC §13.4: oracles call; write source oracle to `runs/<id>/oracle/` and target oracle into the workspace; build; heal round; run both oracles with `iterations: 50`; compare; mismatch-fix rounds with "tests must not get worse" check; report; events.

4.3 **CLI** — `verify <runId>`, `export <runId> --out <dir>` (SPEC §15 — exclude `prefix.txt` and `source/`), and make `run` execute the full pipeline. Exit codes per SPEC §15.

4.4 **Run it:**
```bash
bun run submigrate verify <runId>
```

**✅ Gate M4**
- `reports/equivalence_report.json` exists and validates; every vector compared; both `elapsedMs > 0`; `speedupX` printed; `method: "in-process"`.
- Nothing was written into the source repo: `git -C runs/<runId>/source status --porcelain` prints nothing.

Commit: `M4: equivalence verifier and speedup`.

---

### M5 — Server + Studio (Track B, 10:10–11:55)

Give the Track B agent this brief **as its prompt** (it is self-contained):

> You are building the SubMigrate **server and web Studio**. Read `docs/SPEC.md` sections 2, 4, 6, 8.2, 8.10, 16, 17, 18 and `docs/PLAN.md` §0 and §2 first. The core library is being built at the same time by another agent; its public API is SPEC §6.3 and the shared types are in `packages/schemas` (already done; additive changes only — ask in `docs/DECISIONS.md`). Develop against `fixtures/demo-run/` (copy it into a temp runs folder); you don't need any API keys.
>
> **B1 (25 min)** — `apps/server/src/`: Hono app per SPEC §16: `/api/health`, `/api/runs`, `/api/runs/:id`, SSE `/api/runs/:id/events` (in-memory bus for runs started by the server; tail `events.jsonl` every 500 ms for others; `Last-Event-ID`), `/tree`, `/file` (path-safe), `/ir`, `/api/toolchains`, `/api/workers`; serve `apps/studio/dist`; bind 127.0.0.1; Origin check. Add `apps/cli/src/commands/studio.ts` registering `submigrate studio [--run] [--port]` (Track A imports it in `index.ts` — leave a note in DECISIONS.md).
> **B2 (35 min)** — `apps/studio/`: `index.html`, `src/main.tsx`, `src/styles.css`, components for the header + run picker + FIXTURE badge, KPI bar, DAG, oracle feed, terminal (SPEC §17). All state through `reduce()` from `packages/schemas/src/view.ts`. Import only `@submigrate/schemas` in the browser code.
> **B3 (25 min)** — equivalence tab, chat box (`POST /oracle`), new-migration dialog (`POST /api/runs`), replay endpoint + toolbar (Live · 1× · 5× · 20×).
> **B4 (15 min)** — point the server at a real run folder from Track A (`runs/`) and fix what breaks.
>
> Rules: don't edit `packages/core` or other CLI files; no external CDNs or fonts; no fake numbers outside the fixture; `bun run typecheck && bun test` after each step.

**✅ Gate M5**
```bash
bun run studio:build && bun run submigrate studio --runs-dir fixtures --run demo-run
# open http://127.0.0.1:8765
```
- The fixture renders with a visible **FIXTURE** badge; Replay 5× animates RED → GREEN → parity.
- With a real run: the oracle chat returns a real answer and its card shows cached % and cost.
- The new-migration dialog starts a run (you may stop it after pack).

Commit: `M5: server and Studio`.

---

### M6 — Flagship run + hardening (11:55–12:25, Track A)

6.1 **Fresh full run** (honest numbers, one command):
```bash
bun run submigrate run https://github.com/jmespath/jmespath.py --to go --yes
```
Run it with a long timeout or in the background and follow `runs/<runId>/events.jsonl`. Watch it live in the Studio.

6.2 **Check every number:** real `promptTokens ≥ 1.5M` · warm cache hit ≥ 90% · final tests · parity · speedup (in-process) · Savant cost · worker cost.

6.3 **Export:** `bun run submigrate export <runId> --out examples/jmespath-py-go`.

6.4 **Clean check:** `cd examples/jmespath-py-go/workspace && go test ./...` passes.

6.5 **Second pair** — only if 6.1 is green **and** it's before 12:05: `--to rust` → export to `examples/jmespath-py-rust`.

6.6 **Hardening** — fix only bugs seen in these runs. No new features.

**✅ Gate M6 — FEATURE FREEZE 12:25:** `examples/jmespath-py-go/` is complete with real numbers, and the Studio shows the run.

Commit: `M6: flagship migration example`.

---

### M7 — Ship (12:25–13:10)

7.1 **README.md** (agent writes, human reviews):
- One-line pitch + the pipeline diagram (SPEC §5).
- **"How SubQ Savant 1.4 is used & why RAG / short-context fails"** (mandatory): one cached archive of N real tokens; what each section contributes; the three jobs Savant does (lift, oracle, escalation/verify); why chunked retrieval can't answer "does anything else mutate X?" or "why did commit abc123 add this check?".
- **Real numbers table** from `examples/*/reports/` and `run.json` totals: pair · prompt tokens · warm cache hit % · Savant $ · worker $ · native tests · parity · speedup.
- **Per-section token breakdown** from the pack manifest (honesty about the reference pack).
- Quickstart: `bun install` → `.env` → `bun run submigrate run <repo> --to go` → `bun run submigrate studio`.
- Architecture (packages, run folder), limitations (verified pairs only), roadmap (desktop app).

7.2 **Secret check** (both must print nothing):
```bash
git ls-files | grep -E '(^|/)\.env$'
git log -p | grep -E 'sk-[A-Za-z0-9_-]{20,}'
```

7.3 **Publish** — the human creates the public GitHub repo and pushes (the agent runs `gh repo create` / `git push` only when the human says so). Check visibility in a private browser window.

7.4 **Human:** record the 45 s video (§7), post on X (repo link + video + `@subquadratic` + `#BuiltWithSavant #contest`), submit the form at subq.ai/contextmax, screenshot the confirmation. **Hard stop 13:10 IST.**

---

### M8 — TUI: interactive terminal app (OpenTUI)

A full-screen terminal app, like Claude Code or Codex: `submigrate` with no arguments opens it. You start and watch migrations, open modules and diffs, and ask Savant questions from one input box. It is built with **OpenTUI** (`@opentui/react`, pinned) as a new `apps/tui` package on top of the existing core, events and `reduce()`.

**Full implementation plan, with architecture, steps T0–T6, gates, risks and testing: [`docs/TUI_PLAN.md`](TUI_PLAN.md).**

**✅ Gate M8:** `submigrate` opens the TUI; a finished run replays to its real numbers; `/migrate` runs a live migration with cancel and resume; plain-text questions reach Savant; `dist/submigrate` (single executable) works; every existing CLI command behaves as before.

---

## 5. Cut rules

**Go / no-go checks:**

| Time | If this isn't done… | …then |
|---|---|---|
| 10:35 | M1 | Rust preset drops to SHOULD; Go only. |
| 11:10 | M2 | Studio drops the Code and IR tabs; second pair cancelled. |
| 11:45 | M3 | Skip test amendments in escalation; raise worker concurrency; accept partial green; go to M4. |
| 12:05 | M4 | Record the video from the CLI output + Studio replay of the partial run; report honest numbers. |

**Cut order** (first to go → last): IR edit/approve → module re-migrate → export.zip → Gemini worker → oracle batching → syntax highlighting → TypeScript/Python presets → second pair → replay → new-migration dialog (start runs from the CLI instead).

**Never cut:** real API usage · real test counts · honest numbers · secret hygiene · the README's mandatory Savant section.

---

## 6. Risks and what we do about them

| Risk | Sign | Mitigation |
|---|---|---|
| Rate limit (5M input TPM) with a 2.4M-token prefix → ~2 calls/min | 429s, long waits | Semaphore = 1, token bucket, backoff, `log` events while waiting; per-run oracle cap; batching if needed |
| Slow cold call (lift) | minutes before first output | Streaming + TTFT shown; run lift once and resume afterwards (checkpoints) |
| Cache doesn't hit | `cachedTokens ≈ 0` on warm calls | Byte-identical system prompt + prefix; same `prompt_cache_key` + `x-session-id`; compare request bodies (M2 gate) |
| LLM writes wrong build/test commands | build fails for no code reason | Presets override (D7) |
| Go panic kills the test binary | counts stuck / wrong | `submigrateGuard` in every test (SPEC §11.1) |
| One broken file breaks the whole package | every test red | Revert module to stub after the retry ladder |
| Tests with wrong expected values | a module never turns green | RED rule 5 (no guessing); escalation may amend tests with a citation, logged |
| Workers "cheat" by editing tests | suspicious green | `write_file` allowlist; only Savant may amend tests, logged as `escalation` |
| Source oracle bug | mismatches that aren't real | Oracle is tiny and saved with the report; mismatch-fix may fix an oracle only with proof |
| Speedup inflated by start-up time | absurd × numbers | In-process timing only (SPEC §8.6) |
| Costs run away | spend climbs | `SUBMIGRATE_MAX_RUN_USD` guard; agent rule 12 |
| API details differ from the spec | errors in M0 | `ping` + `API_NOTES.md` before building on them |
| Running out of time | gates slip | Cut rules (§5); flagship run starts by 11:55 at the latest |

---

## 7. Demo video script (45 s)

Use **real** numbers from the flagship run. Replay mode gives smooth footage.

| Time | Screen | Shows |
|---|---|---|
| 0:00–0:07 | Terminal | `submigrate run https://github.com/jmespath/jmespath.py --to go` → PACK line: "N tokens · tests + source + git history + Go stdlib · one cached prefix · zero RAG" |
| 0:07–0:18 | Studio | LIFT → the DAG appears; RED baseline 0/N |
| 0:18–0:34 | Studio (replay 5×) | workers coding; oracle cards with cached % and cost; tests climbing to N/N; one question typed in the chat → answer |
| 0:34–0:45 | Studio, Equivalence tab | parity · speedup (in-process) · total Savant cost |

---

## 8. Submission checklist

- [ ] Real `subq-savant-1.4` migration run done (real tokens, cache hit, cost, tests, equivalence).
- [ ] Public GitHub repo with README explaining how Savant is used and why RAG / short-context fails.
- [ ] `examples/jmespath-py-go/` committed; `go test ./...` passes there.
- [ ] Public X post with (a) repo link, (b) 40–55 s video, (c) `@subquadratic`, (d) `#BuiltWithSavant` and `#contest`.
- [ ] Entry form submitted at subq.ai/contextmax with the X post URL + repo URL **before 13:10 IST**; confirmation screenshot saved.
