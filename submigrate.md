# SubMigrate — Universal Any-to-Any Codebase Migration Platform & Multi-Agent Studio (Powered by Savant 4M)

> Complete product, architecture, and implementation blueprint distilled from our strategy session for **The Contextmaxxing Competition** ([subq.ai/contextmax](https://subq.ai/contextmax)).

---

## 1. Competition Intel & Rules (`subq.ai/contextmax`)

- **Hard Deadline:** **Friday, Dec 18, 2026 at 11:59 PM PT** = **Saturday, Dec 19, 2026 at 1:29 PM IST** *(submit by 1:10 PM IST for safety buffer)*.
- **Total Prize Pool:** **\$40,000** (every prize paid **50% USD cash + 50% SubQ API credits**):
  - **Grand Prize:** \$20,000 (\$10K cash + \$10K credits) — Best overall project
  - **Best Coding Application:** \$5,000 (\$2.5K cash + \$2.5K credits) — Repo-scale coding
  - **Best Document Intelligence:** \$5,000 (\$2.5K cash + \$2.5K credits) — Insight across massive documents
  - **Best Agent Workflow:** \$5,000 (\$2.5K cash + \$2.5K credits) — New harnesses, multi-agent, long-horizon workflows
  - **Most Viral:** \$5,000 (\$2.5K cash + \$2.5K credits) — Judged by staff on demo clarity, post creativity/quality, and X reach (snapshot at 11:59 PM PT; **no paid ads or bots**).
- **Judges:** Alex Whedon (Co-founder & CEO), Saul Ramirez (Head of Research), Richard Rabbat (CPO).
- **4 Judging Criteria (in priority order):**
  1. **Use of Long Context *(also the official tiebreaker!)*:** Does it depend on Savant seeing massive context in one request in a way RAG / short-context models cannot match? *"If your project would work just as well on a small context model, it won't win."*
  2. **Technical Execution:** Actually works end-to-end, clean code, verifiable real Savant API runs.
  3. **Usefulness:** Would engineers actually use this tomorrow?
  4. **Originality:** Fresh paradigm—not another "chat with repo / chat with PDF" wrapper.
- **Key Rules:**
  - Up to **3 different projects** per person/team (each with its own public repo, X post, and entry form); every entry is automatically considered for all categories it fits.
  - **Multi-model setups are explicitly allowed:** *"Yes, as long as Savant does the long-context work"* (FAQ & Official Rules §5).
  - Paid API usage counts equally (free week ended Dec 13).
  - Winners announced week of Dec 21 via email + X DM.
  - `savant-eval` stays separate to share directly with Subquadratic's team.
- **Observed Competition Landscape (`#BuiltWithSavant`):**
  - Existing entries mostly load 300K–800K tokens (e.g., `sketchbook-subq` loading 690K Manim docs, `subq-synth` KB loops, `subq-lab` local cached repo harness).
  - **Our edge:** Genuine **1.5M–3.0M real engineering tokens** in one prompt-cached session solving a problem RAG structurally cannot solve, with live compiler + behavioral parity proof.

---

## 2. The Core Idea: Universal Semantic-Lifting Migration (Any Language → Any Language)

Normal AI code migrators translate **forward, line-by-line** (`fileA.ext1` → `fileA.ext2`) and hardcode brittle rules for one language pair. That fails because:
- It copies legacy hacks, dead code, and awkward source-language patterns straight into the target language.
- RAG/chunked file-by-file translation creates a **"Frankenstein codebase"** where every file invents incompatible types, error handling, and hidden state assumptions.

**SubMigrate is a full interactive Web Studio + Multi-Agent Orchestrator that migrates ANY source language/framework to ANY target language/framework** (Python, Rust, Go, TypeScript/JS, Java, C#, C++, Kotlin, Swift, Ruby, Elixir, Zig, PHP, etc.) using the exact same principle a compiler/decompiler uses—lifting into a language-neutral **Intermediate Representation (IR)** before lowering:
1. **Lift First, Lower Second (Language-Agnostic Feature IR):** Instead of translating lines, Savant reads the **entire codebase + human test suite + full git history + target language/framework docs** in a single 2M–3M token cached window and lifts it into a universal **Feature-Level Intermediate Representation (`feature_ir.json`)** plus a dynamic **`ToolchainSpec`** (exact build, test, stub, and oracle commands for *any* source and target stack).
2. **Human Tests as the Behavioral Intent Compass (Not a Straitjacket):**
   - Human-written tests reveal *how the codebase is actually used in production*, which public contracts matter, and which nasty edge cases broke in production before.
   - We use human tests as a **high-signal context & hint layer** to guide the Feature IR—not as a rigid 1-to-1 mocking script.
3. **Full Original Source Stays Pinned in 4M Cache:**
   - Unlike black-box binary reverse-engineering, Savant keeps the **entire original source + full `git log -p`** pinned in cache throughout the entire migration—so it captures both tested features *and* untested edge cases ("dark code") across any language pair.

```text
[Any Source Repo + Human Tests + Git History + Target Language/Framework Docs]
                     (1.5M–3.5M tokens in ONE cached prefix)
                                      │
                       LIFT (Language-Neutral Analysis)
                                      ▼
   [Universal Feature IR + Dynamic ToolchainSpec + Locked Target API + DAG]
                                      │
            LOWER (Parallel Coder Agents + Savant 4M Oracle, 95%+ Cached)
                                      ▼
 [Idiomatic Target Codebase (ANY Lang) + Native Tests + Behavioral Equivalence]
```

---

## 3. Complete 4-Stage Harness Architecture

All calls across Stages 1–3 share ONE immutable **`prompt_cache_key`** (and `x-session-id` header) so repeat turns pay **\$0.01/1M cached input** instead of \$0.10/1M.

### Stage 0 — Universal Context Packer (`1.5M–3.5M` Real Tokens, Any Stack)
Packs four legitimate engineering artifacts for **any** repository and target stack into one deterministic cached prefix:
1. **Human Test Suite** — Auto-detected across any language (`tests/`, `spec/`, `__tests__/`, `*_test.*`, `*Test.java`, etc.) as the production behavioral intent layer.
2. **Complete Source Repository** — Every module, manifest, schema, and config file.
3. **Git Commit History (`git log -p`)** — Preserves the *why* behind weird edge-case bugfixes and historical regressions (something file-only or RAG tools lose completely).
4. **Target Language & Framework Reference Pack** — Dynamically assembled stdlib/framework idioms & API docs for whatever target stack the user picked (e.g., Rust/Axum, Go, TypeScript/Hono, Kotlin, Java 21, Elixir, C++20, Python, Zig).

### Stage 1 — Semantic Lift & Dynamic Toolchain Resolution (1 Cold Call, ~\$0.20–\$0.35)
Savant reads the entire cached context at once and outputs a strict **`feature_ir.json`** containing:
- **Dynamic `ToolchainSpec` (How Any-to-Any Works Without Hardcoding):** Exact project manifest files, build/typecheck command, test runner command, stub syntax (`todo!()`, `panic(...)`, `throw new Error(...)`, `raise NotImplementedError`, etc.), and stdin/stdout oracle command for **both** the source and target languages.
- **Feature Inventory:** High-level capabilities anchored by how human tests exercise the app in production.
- **Locked Target API Contract:** Exact idiomatic target types/classes/traits/interfaces, error conventions, and function signatures (eliminating cross-file signature drift).
- **Cross-Language Limitation & Hazard Map:** Source→target paradigm shifts (e.g., GC/dynamic typing → Rust ownership, callback/async → structured concurrency, inheritance → composition/traits) plus subtle invariants from human tests + `git log -p`.
- **Topological Build DAG & Untested "Dark Code" Report:** Ordered dependency graph + behaviors in source not covered by human tests so nothing is silently dropped.

### Stage 2 — Compile/Check-Ready RED Baseline (Stubs + Native Tests First)
Using `feature_ir.json` and its `ToolchainSpec` (on the **warm cached session**), SubMigrate generates TWO things together:
1. **Target Project Manifests & Interface Stubs:** All locked types and exported signatures filled with the target language's standard unimplemented stub.
2. **Clean Idiomatic Native Target Tests:** Guided by the human tests' production scenarios & edge cases (expressing intent natively in the target language's test framework rather than copying source-language mocking hacks).
- **Immediate Verification:** Universal `ToolchainRunner` runs `target_toolchain.build_cmd` & `test_cmd` → **builds/typechecks cleanly** and establishes **`0 / N passing (ALL RED)`**!

### Stage 3 — Multi-Model Orchestrator Loop (Savant 4M Oracle + Pluggable Coders)
This is where **Savant 1.4** and a **specialist coder model** (like Claude Opus, GPT, Gemini, or even Savant `low`) team up — each doing what it is best at:

#### How the Team Splits the Job (In Simple English)
- **SubQ Savant 1.4 = The "Whole-Repo Brain" (4M-Context Reasoning Oracle)**
  - Holds the entire **2M–3M token** repo + human tests + full git history + target docs in memory (95%+ prompt-cached at **\$0.01/1M**!).
  - Understands how every file connects, finds cross-language limitations, writes clear step-by-step **Work Orders** for each module, and answers live global questions via a tool called `query_global_oracle(question)`.
  - Acts as the **Global Auditor & Escalation Brain**: whenever a worker breaks something across files, Savant sees the *whole* codebase and tells it exactly why and how to fix it.
- **Specialist Coder Pool (Opus / GPT / Gemini — pluggable!) = The "Hands" (Parallel Builders)**
  - Each worker only receives a small, clean **~5K-token Work Order** from Savant (so you never pay \$15/1M for giant prompts or hit 200K context limits!).
  - Writes clean, idiomatic target-language code in parallel, handles tricky local syntax/type/compiler cruxes in whatever target language was chosen, and runs the target toolchain (`0/68 → 19/68 → 44/68 → 68/68 GREEN`).
  - Whenever a worker isn't sure about something outside its single file (*"Wait—does ANY other file modify this field? Why did that 2024 commit add this weird check?"*), it calls **`query_global_oracle()`** to ask Savant—who answers in seconds from the 96%-cached 4M context!

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  SUBQ SAVANT 1.4 — The 4M-Context Whole-Repo Brain ($0.01/1M cached)    │
│  Holds: Full Source + Human Tests + git log -p + Target Docs (2.5M tok) │
│                                                                         │
│  • Lifts Feature IR & spots language limitations                        │
│  • Hands out small, clear Work Orders for each module                   │
│  • Answers `query_global_oracle()` questions RAG can't answer           │
│  • Reviews final code & solves cross-file failures                      │
└───────────────────────────────▲───────────────────────┬─────────────────┘
                                │                       │
         "Does ANY file mutate  │                       │ Exact cross-file
          X? Why did commit     │                       │ answer + citations
          a4f9 exist?"          │                       │
                                │                       ▼
┌───────────────────────────────┴─────────────────────────────────────────┐
│  SPECIALIST CODER POOL (Opus / GPT / Gemini / Savant-low — pluggable)   │
│  • Works in parallel on small 5K-token Work Orders                      │
│  • Nails local code craft, idioms & compiler/borrow-checker cruxes      │
│  • Calls Savant whenever it hits a cross-repo unknown                   │
└─────────────────────────────────────────────────────────────────────────┘
```

#### Important Framing Rule for the Judges
- **NEVER describe Savant as "just RAG" or "just a search box."**
- **RAG** only fetches keyword-similar text chunks—it **cannot** answer global questions like *"does ANY file in this repo ever mutate `Session.headers`?"* or *"what broke in 2024 that forced this edge case?"*
- **Savant 1.4** actually **reasons** over all 2.5M–3M tokens at once to give globally verified answers, architectural plans, and cross-repo audits—making Savant the **indispensable brain** while Opus/GPT handle fast, surgical local code writing.

### Stage 4 — The Mic-Drop Feature: Behavioral Equivalence Verifier & Speedup Proof
AI-written unit tests alone can be too easy or mirror buggy target code. Instead, treat the **original codebase as the Ground-Truth Oracle**:

```text
Shared Real Test Vectors (`vectors.json`, e.g., 50 gnarly edge cases)
     ├──▶ Run through ORIGINAL codebase  ──▶ Output A + Time A (e.g. 184 ms)
     └──▶ Run through REWRITTEN codebase ──▶ Output B + Time B (e.g. 6 ms)
                                                   │
                                                   ▼
                                       Compare Output A == Output B
                                       • Match (50/50) → 100% Parity + 30.6× Faster!
                                       • Diverge (#23) → Feed exact diff back to cached
                                         Savant session → Auto-fix → Re-verify!
```

---

## 4. Key Engineering Traps Solved

| Trap | Why It Breaks Naive Migrators | How SubMigrate Solves It |
| :--- | :--- | :--- |
| **Output Explosion** | Trying to generate 2M tokens of new code takes hours and costs a fortune in output tokens (\$0.50/1M). | **Input-heavy, surgical-output:** Load 1.5M–3M real context (source + tests + `git log -p` + target docs) to rewrite a clean, real 15–40 file library completely in ~5–10 mins for **<\$1.50**. |
| **Uncompilable Test Suite (Trap 1)** | Writing tests first in statically typed/compiled target languages fails to build because types/functions don't exist yet; later modules drift in signatures. | **Frozen Stubs + Tests Together:** Generate locked signatures + stubs via `ToolchainSpec` alongside native tests so the target build/typecheck passes at Turn 1 (`0/N RED`). |
| **White-Box / Mock-Coupled Tests (Trap 2)** | 20–40% of real tests use source-language mocking internals or private `_helper` assertions that force ugly non-idiomatic target code. | **Human Tests as Behavioral Hints:** Lift the *production intent* into `feature_ir.json` and express verification cleanly using idiomatic target patterns + differential oracle checks. |
| **Hardcoded Language Pairs** | Traditional migration tools only work for 1 hardcoded pair (`Python→Go`) and break on everything else. | **Declarative `ToolchainSpec` + Universal Runner:** Savant synthesizes exact manifest, build, test, stub, and stdin/stdout oracle commands for **any** source and target language/framework. |
| **Untested "Dark Code"** | Test-only migration silently drops behaviors lacking unit tests. | Keep full original `src/` in the 4M cached window; Stage 1 explicitly sweeps untouched code paths into `feature_ir.json`. |

---

## 5. SubQ Savant 1.4 Technical Guardrails (Reusable from `savant-eval`)

Reuse `SubQProvider` patterns from [subq.py](file:///Users/yousuf/Documents/projects/savant-eval/src/savant_eval/providers/subq.py):
- **Endpoint & Model:** `https://api.subq.ai/v1`, model `subq-savant-1.4` (`4,194,304` shared input+output context).
- **Pricing:** `\$0.10 / 1M` input | **`\$0.01 / 1M` cached input** | `\$0.50 / 1M` output (reasoning tokens billed at output rate & share `max_tokens`).
- **Prompt Caching:** Pass **both** `extra_body={"prompt_cache_key": key}` and `extra_headers={"x-session-id": key}` on every turn after Stage 0.
- **Hard API Constraints:**
  - Omit `temperature` (or set strictly to `1`; any other value returns `400`).
  - `reasoning_effort` must be `"low"`, `"high"`, or `"max"` (never `"none"`).
  - Never combine `tools` and `response_format` in the same call.
  - Inline JSON payload cap is **25 MiB** → auto-switch to SubQ Files API (`POST /v1/files`) + Responses API when payload > `22 MiB`.
  - Default org rate limit is **5,000,000 input TPM / concurrent input tokens** → pace multi-million-token calls sequentially.

---

## 6. Interactive Web Studio, Demo Strategy & Submission Blueprint

### SubMigrate Studio (Full Web App — Not Just a CLI!)
SubMigrate runs as a **full interactive Web Studio** (FastAPI + WebSocket/SSE backend + rich interactive browser workspace, plus CLI & REST API):
1. **Universal Launchpad:** Paste **any GitHub URL** or local path → auto-detects source stack → choose **ANY target language & framework** (presets + free-text custom target stack like `Python → Rust`, `Express/JS → Go`, `Java → Kotlin`, `Ruby → TypeScript`, `C++ → Rust`) + select your **Worker Model** (`Opus / GPT / Astra / Gemini / Savant`).
2. **Interactive Feature-IR Architect View:** Visually explore and edit the lifted Feature IR, cross-language hazard map, and dependency DAG before/during lowering (supports **1-Click Auto-Pilot** or **Interactive Review Mode**).
3. **Live Multi-Agent Orchestration Canvas:** Watch parallel coder workers build modules across the DAG in real time, with live compiler/test terminal drawers (`0/N RED → N/N GREEN`) and live **Worker ↔ Savant 4M Oracle** Q&A cards.
4. **Interactive "Chat With Savant 4M Repo Oracle" Sidebar:** Ask Savant questions directly against the **96%-cached 4M session** (`$0.01/1M`), inspect side-by-side Source ↔ Target diffs, trigger targeted module re-synthesis, run the **Behavioral Equivalence & Speedup Benchmark**, and export/download the migrated repo.

### Choosing Showcase Demos for the 45-Second X Video
- Because SubMigrate is **universal (any language → any language)**, show the **language selector supporting any source/target stack** in the Web Studio UI, and include **2 real verified migrations** (or 1 primary live run + 1 second-pair proof in the repo `examples/`) to prove universality—e.g., `Python → Rust` or `Python → Go` AND `JS/TS → Rust/Go`!
-*(Tip for sprint timing: verify your first complete 100%-green flagship run on a fast-compiling target toolchain first so you have a guaranteed green recording locked early, then run a second language pair to flex universal any-to-any capability!)*

### X Post Structure (Must Include All 4 Required Elements)
> Built **SubMigrate** — a universal **any-language → any-language** codebase migration studio & multi-agent orchestrator powered by `@subquadratic` Savant 1.4's 4M context.
>
> Paste any repo, pick any target language. Savant holds the ENTIRE source + human tests + `git log -p` + target docs (**2.4M tokens**) in ONE cached session, lifts a language-neutral Feature IR, compiles a RED test suite first, and acts as a live **4M Reasoning Oracle** (`\$0.01/1M` cached) guiding parallel coder agents until 100% GREEN + verified behaviorally identical.
>
> Result: **100% output parity · 96% prompt-cached · \$0.78 Savant cost.**
>
> Repo: `github.com/<you>/submigrate`
> `#BuiltWithSavant #contest`

### Pre-Submission Checklist (Hard Stop: 1:15 PM IST / 11:45 PM PT)
- [ ] Real `subq-savant-1.4` live migration run completed (real token counts, cache hit %, cost, passing compiler + equivalence output).
- [ ] Public GitHub repo pushed with a clear `README.md` explaining **how Savant is used** and **why RAG / short-context fails**.
- [ ] Public X post live with: **(a)** GitHub repo link, **(b)** 40–55s demo video/screenshots, **(c)** `@subquadratic` tag, **(d)** BOTH `#BuiltWithSavant` and `#contest`.
- [ ] Entry form submitted at `https://subq.ai/contextmax` with exact X post link + repo link **before 11:59 PM PT (1:29 PM IST)**.

---

## 7. Product Design & Requirements (PDR)

### 7.1 Product Vision
**SubMigrate** is a universal **any-language → any-language** codebase migration platform, interactive **Web Studio**, and multi-agent orchestrator (with REST/WebSocket API + CLI). Whether migrating `Python → Rust`, `Java → Go`, `Express/JS → TypeScript/Hono`, `Ruby → Elixir`, or `C++ → Rust`, SubMigrate uses **SubQ Savant 1.4's 4M-token context window** as a persistent "Whole-Repo Brain" to lift a language-neutral **Feature IR**, synthesize a dynamic target toolchain, coordinate parallel frontier coder agents, and verify 100% behavioral parity against the original software.

### 7.2 User Story & Interactive Studio Workflow
> *"As an engineer migrating a codebase between any two languages, I open **SubMigrate Studio** in my browser, paste a GitHub URL (or pick a local folder), select any target language/framework and coder model (Opus / GPT / Astra / Gemini / Savant), and click **Lift & Migrate**. In real time, I watch Savant pack 2M+ tokens (tests + source + git history + target docs), inspect or edit the lifted Feature-IR graph, watch parallel agents take the native target test suite from `0/N RED` to `N/N GREEN`, chat directly with Savant's cached 4M Repo Oracle, verify 100% behavioral equivalence + speedup, and export the new repo."*

### 7.3 Functional Requirements
- **FR-1 (Universal 4M Context Packing):** Ingest any GitHub URL or local repo and bundle (1) auto-detected human test files across any language, (2) all source/manifest files, (3) `git log -p` commit history, and (4) target-language/framework reference docs into one deterministic prefix (`1.5M–3.5M` tokens) pinned to a single `prompt_cache_key`.
- **FR-2 (Language-Agnostic Feature IR & Dynamic `ToolchainSpec`):** Call Savant 1.4 to emit `feature_ir.json` containing features, public contracts, human-test edge cases, git-history hazards, untested "dark code" behaviors, a topological DAG, **and** a declarative `ToolchainSpec` (build, test, stub, and oracle commands for *any* source and target language—no hardcoded language-pair ceiling).
- **FR-3 (Interactive Web Studio + Auto-Pilot & Review Modes):** Provide a full browser-based Studio (backed by FastAPI + WebSockets/SSE) to launch migrations, inspect/edit the Feature IR before lowering, view live split-pane Source ↔ Target code diffs, chat live with Savant's 96%-cached 4M Oracle, re-migrate individual modules with custom prompts, and export ZIP/Git branches (alongside full CLI automation).
- **FR-4 (Build-Ready RED Baseline Across Any Language):** Generate target manifests, locked type/signature stubs, and idiomatic native target tests so `target_toolchain.build_cmd` succeeds on Turn 1 and `test_cmd` records a real `0 / N` RED baseline.
- **FR-5 (Multi-Model Orchestration + Live `query_global_oracle` Tool):** Dispatch `~5K`-token module Work Orders in parallel DAG waves to a pluggable coder pool (`Opus / GPT / Astra / Gemini / Savant-low`), giving every worker live tool access to Savant's cached 4M session (`$0.01/1M`).
- **FR-6 (Universal Toolchain Self-Healing):** Run `target_toolchain.build_cmd` & `test_cmd` after each wave; route local syntax/type errors to the worker (up to 2 retries) and escalate cross-module/semantic errors to Savant's cached 4M context.
- **FR-7 (Language-Agnostic Behavioral Equivalence & Speedup Verifier):** Run shared `vectors.json` inputs over stdin/stdout JSON harnesses in both the **original language** and **target language**, assert 100% output parity, measure wall-clock speedup (`×`), and auto-escalate mismatches to Savant.
- **FR-8 (Checkpointed State & Replay):** Persist every project, IR revision, event log, and generated workspace so sessions survive restarts and can be replayed smoothly in the Studio.

### 7.4 Non-Functional Requirements
- **Cost Efficiency:** Total Savant API spend per migration run must stay under **\$2.00** by maintaining **>90% prompt-cache hit rate** (`\$0.01/1M` cached input) after Stage 1.
- **Wall-Clock Speed:** End-to-end migration of a 15–40 file project finishes in **<10 minutes** via parallel worker execution per DAG wave.
- **Zero-Friction Full-Stack App:** FastAPI backend serves both the REST/WebSocket orchestrator API and the interactive Web Studio UI out of one single command (`submigrate studio`) with zero fragile bundler setup.
- **Determinism & Proof:** Zero mocked results in live runs—every green badge comes from a real subprocess compiler/runtime exit code `0` and real stdin/stdout JSON parity.

### 7.5 Scope Guardrails
- Support **any source and target language** with an installed local CLI toolchain (or optional Docker container runner); dynamically check installed toolchains in the Studio UI before launch.
- Extract behavioral intent from human tests rather than forcing source-language mocking internals (`mock.patch`, reflection hacks) 1-to-1 into the target language.
- Focus on a rock-solid single-tenant local/self-hosted Studio + API + CLI rather than multi-tenant billing/auth boilerplate.

---

## 8. Technical Specification (Tech Spec)

### 8.1 Repository Structure (`submigrate/`)
```text
submigrate/
├── pyproject.toml                 # uv project (fastapi, uvicorn, websockets, openai, anthropic, httpx, pydantic, typer, rich, tiktoken)
├── README.md                      # Architecture, "Why 4M + Not RAG", Any-to-Any design, benchmarks, usage
├── .env.example                   # SUBQ_API_KEY, ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY
├── docs_corpus/                   # Dynamic target-stack reference builder + curated idiom packs (Rust, Go, TS, Python, Java, Kotlin, C#, C++, Elixir, Zig, etc.)
├── src/submigrate/
│   ├── __init__.py
│   ├── schemas.py                 # Pydantic models: ToolchainSpec, FeatureIR, ModuleSpec, WorkOrder, StudioEvent, EquivalenceReport
│   ├── packer.py                  # Stage 0: Clones GitHub URL / reads path; packs tests + src + git log -p + target docs
│   ├── providers/
│   │   ├── savant.py              # Adapted from savant-eval SubQProvider (4M guardrails, cache key, Files API)
│   │   └── workers.py             # Pluggable WorkerProvider (Opus / GPT / Astra / Gemini / Savant-low) + tool loop
│   ├── toolchain/
│   │   ├── presets.py             # Fast verified defaults & environment detector (`rustc`, `go`, `node/bun`, `python`, `javac`, `dotnet`, `clang++`, etc.)
│   │   └── runner.py              # UniversalToolchainRunner executing any declarative `ToolchainSpec` (local subprocess or optional Docker)
│   ├── pipeline/
│   │   ├── orchestrator.py        # Stateful async migration controller (supports Auto-Pilot & Interactive Review pause/resume)
│   │   ├── stage1_lift.py         # Savant lifts 2M-3.5M context -> universal feature_ir.json + ToolchainSpec + vectors.json
│   │   ├── stage2_red.py          # Generates manifests + locked stubs + native tests -> verifies build & 0/N RED
│   │   ├── stage3_lower.py        # Parallel DAG wave runner + query_global_oracle() + universal self-heal loop
│   │   └── stage4_equivalence.py  # Universal stdin/stdout JSON oracle runner (Any Source Lang vs Any Target Lang)
│   ├── api/
│   │   └── app.py                 # FastAPI + WebSocket/SSE Studio backend (launch, edit IR, chat with 4M Oracle, remigrate module, export ZIP)
│   ├── studio/
│   │   ├── index.html             # Full interactive Web Studio SPA (Launchpad, IR Graph Editor, Live Agent Canvas, Split Diff, 4M Oracle Chat)
│   │   ├── app.js                 # WebSocket live state, interactive DAG, code diff inspector, Oracle chat, replay controls
│   │   └── styles.css             # Clean dark-mode IDE/Studio styling
│   └── cli.py                     # `submigrate studio` (launches full web app), `submigrate run`, `submigrate pack`, `submigrate ping`
└── examples/                      # Verified real migrations across multiple language pairs
```

### 8.2 Exact Prefix Layout for Maximum SubQ Prompt Cache Hits
Prompt caching hits when the **leading token prefix is 100% byte-identical** across requests. Every call to `subq-savant-1.4` (Stages 1–4 **and** live user chat in the Studio!) uses the exact same `system_prompt` and places the packed archive **first**, appending dynamic tasks at the end:

```text
[SYSTEM PROMPT] (Frozen across ALL Savant calls)
[USER MESSAGE]
  === SECTION 1: HUMAN TEST SUITE (AUTO-DETECTED BEHAVIORAL INTENT & EDGE CASES) ===
  ... all test files ...
  === SECTION 2: COMPLETE ORIGINAL SOURCE REPOSITORY ===
  ... all source & manifest files ...
  === SECTION 3: GIT COMMIT HISTORY (git log -p) ===
  ... commit diffs & regression context ...
  === SECTION 4: TARGET LANGUAGE & FRAMEWORK REFERENCE PACK ===
  ... target language/framework idioms, stdlib & API reference ...
  === END OF IMMUTABLE REPOSITORY ARCHIVE ===          <-- Everything above (~2.2M tokens) caches at $0.01/1M!

  === CURRENT TASK (Dynamic Tail — ~1K to 15K tokens) ===
  ... Stage 1 Lift OR Worker query_global_oracle() OR Studio User Chat OR Escalation Diff ...
```

### 8.3 Core Data Contracts (`schemas.py`)

#### 1. Universal `FeatureIR` + `ToolchainSpec` (`feature_ir.json`)
```json
{
  "project_name": "migrated-project",
  "source_language": "any-source-lang",
  "target_language": "any-target-lang",
  "target_framework": "optional-framework",
  "source_toolchain": {
    "language": "python",
    "test_cmd": "pytest -q",
    "oracle_cmd": "python3 .submigrate_oracle_source.py"
  },
  "target_toolchain": {
    "language": "rust",
    "manifest_files": {"Cargo.toml": "[package]\nname = \"...\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[dependencies]\nserde = { version = \"1\", features = [\"derive\"] }\nserde_json = \"1\"\n"},
    "build_cmd": "cargo test --no-run",
    "test_cmd": "cargo test",
    "stub_body": "todo!(\"submigrate stub\")",
    "oracle_file": "src/bin/submigrate_oracle.rs",
    "oracle_cmd": "cargo run --quiet --release --bin submigrate_oracle"
  },
  "cross_language_shift_notes": [
    "Replace dynamic duck-typed nodes with strongly typed tagged enum ASTNode",
    "Convert mutable shared parser cursor into owned &mut Cursor struct"
  ],
  "global_types": [
    {"name": "ASTNode", "target_path": "src/types.rs", "definition": "pub enum ASTNode { ... }"}
  ],
  "modules": [
    {
      "id": "lexer",
      "target_path": "src/lexer.rs",
      "test_path": "tests/lexer_test.rs",
      "source_files": ["pkg/lexer.py"],
      "depends_on": [],
      "public_signatures": ["pub fn tokenize(expr: &str) -> Result<Vec<Token>, LexError>"],
      "behavioral_rules": ["Unclosed literal must return LexError with byte offset"],
      "edge_cases_from_human_tests": ["Escaped quotes inside raw strings (test_lexer.py:L84)"],
      "git_history_hazards": ["Commit 8a3f12: preserve unicode surrogate pairs"],
      "untested_dark_behaviors": ["Empty input returns Err(LexError::Empty) instead of empty Vec"]
    }
  ],
  "equivalence_contract": {
    "operations": ["tokenize", "evaluate"],
    "stdin_schema": "[{\"id\": \"...\", \"op\": \"evaluate\", \"args\": [...]}]",
    "stdout_schema": "{\"results\": [{\"id\": \"...\", \"ok\": true, \"value\": ...}], \"elapsed_ms\": 1.23}"
  }
}
```

#### 2. Worker & Studio Tool Schema: `query_global_oracle`
Available **both** to parallel coder agents automatically during Stage 3 **and** interactively to the human developer inside **SubMigrate Studio**:
```json
{
  "name": "query_global_oracle",
  "description": "Query the 4M-context Savant Global Oracle about cross-file behavior, callers, shared state, human test expectations, language-shift hazards, or git history across the entire repository.",
  "parameters": {
    "type": "object",
    "properties": {
      "question": {"type": "string", "description": "Specific cross-repo or behavioral question."}
    },
    "required": ["question"]
  }
}
```

#### 3. FastAPI + WebSocket Studio Endpoints (`api/app.py`)
- `GET /api/toolchains` — Lists detected local compilers/runtimes (`rustc`, `go`, `node`, `bun`, `python3`, `javac`, `dotnet`, `clang++`, `ruby`, `elixir`, `zig`, `docker`) + allows custom toolchain commands.
- `POST /api/migrations` — Starts a migration (`repo_url_or_path`, `source_lang` auto/explicit, `target_lang`, `target_framework`, `worker_model`, `mode: "autopilot" | "interactive"`).
- `WS /ws/migrations/{run_id}` — Pushes real-time events (`context_packed`, `ir_lifted`, `red_baseline`, `wave_started`, `worker_stream`, `oracle_qna`, `test_progress`, `equivalence_result`, `cost_update`).
- `PUT /api/migrations/{run_id}/ir` & `POST /api/migrations/{run_id}/approve` — Lets the user edit/approve the Feature IR in the Studio before Stage 2/3 begins.
- `POST /api/migrations/{run_id}/oracle` — Live human chat against Savant's 96%-cached 4M repo session (`$0.01/1M`!).
- `POST /api/migrations/{run_id}/modules/{module_id}/remigrate` — Re-runs a single module with custom user instructions and re-verifies tests.
- `POST /api/migrations/{run_id}/equivalence` — Triggers (or re-runs) the cross-language Behavioral Equivalence & Speedup benchmark.
- `GET /api/migrations/{run_id}/files` & `GET /api/migrations/{run_id}/export.zip` — Live Source ↔ Target split file viewer & 1-click ZIP export.

---

## 9. Implementation Plan (Roadmap, Milestones & Micro-Checkpoints)

> Follow these milestones strictly in order. Do **not** advance past a milestone until its **Checkpoint Gate** passes.

### Milestone 0 — Project Bootstrap & Multi-Provider Core *(~15 min)*
- [ ] **Step 0.1:** Create `/Users/yousuf/Documents/projects/submigrate`, initialize `git init`, `.python-version` (`3.12`), `.gitignore`, `.env.example`, and `pyproject.toml` (`fastapi`, `uvicorn[standard]`, `openai`, `anthropic`, `httpx`, `pydantic`, `typer`, `rich`, `tiktoken`; run `uv sync`).
- [ ] **Step 0.2:** Port `SubQProvider` from `savant-eval/src/savant_eval/providers/subq.py` into `src/submigrate/providers/savant.py` (preserving streaming TTFT, `prompt_cache_key` + `x-session-id`, `reasoning_effort`, no `temperature`, 22 MiB Files API fallback, and cost tracking).
- [ ] **Step 0.3:** Implement `WorkerProvider` in `src/submigrate/providers/workers.py` supporting Claude (`Opus/Sonnet`), OpenAI (`GPT/Astra`), Gemini, and `savant-low` fallback with unified tool-calling support.
- [ ] **Step 0.4:** Implement `schemas.py` (`ToolchainSpec`, `FeatureIR`, `ModuleSpec`, `WorkOrder`, `StudioEvent`, `EquivalenceReport`) and async `EventBus` (writes `events.jsonl` + broadcasts to active WebSockets).
- **✅ Checkpoint M0:** `uv run submigrate ping` verifies live responses + usage telemetry from Savant 1.4 and the active Worker provider.

---

### Milestone 1 — Universal 4M Context Packer & Toolchain Detector *(~20 min)*
- [ ] **Step 1.1 (`packer.py`):** Accept either a local path or any GitHub HTTPS URL (auto shallow/history clone), auto-detect source language(s) and test directories across ecosystems (`pytest`, `jest/vitest`, `cargo test`, `go test`, `junit`, `rspec`, etc.), and pack:
  1. Human test suite
  2. Complete source & project manifests
  3. Git commit history (`git log -p` scaled cleanly so total prefix lands in the `1.5M–3.2M` token sweet spot)
  4. Target language & framework reference pack (dynamically loaded/synthesized for **any** requested target stack)
- [ ] **Step 1.2 (`toolchain/presets.py` + `toolchain/runner.py`):** Build `detect_installed_toolchains()` and `UniversalToolchainRunner` capable of executing any declarative `ToolchainSpec` (`write_manifests`, `build`, `run_tests` with smart pass/fail counter parsing, and `run_oracle_json`).
- **✅ Checkpoint M1:** Packing a real repo produces a clean 4-section immutable prefix (`1.5M–3.0M` tokens), a deterministic `prompt_cache_key`, and `detect_installed_toolchains()` accurately reports available local compilers/runtimes.

---

### Milestone 2 — Stage 1 Universal Semantic Lifter & Stage 2 RED Baseline *(~30 min)*
- [ ] **Step 2.1 (`stage1_lift.py`):** Prompt Savant 1.4 (`reasoning_effort="high"`, cold cache call #1) over the packed archive + detected host toolchains to produce a validated universal `feature_ir.json` (including `source_toolchain`, `target_toolchain`, `cross_language_shift_notes`, locked `global_types`, acyclic `modules` DAG, and 35–50 `vectors.json` behavioral test vectors).
- [ ] **Step 2.2 (`stage2_red.py`):** Materialize `target_toolchain.manifest_files`, locked type definitions, stubbed functions (`target_toolchain.stub_body`), and idiomatic native target test files.
- [ ] **Step 2.3:** Run `UniversalToolchainRunner.build()` (with 1 automatic self-heal pass if any generated stub/test has an import or syntax typo), then run `run_tests()` to verify the **RED Baseline (`0 / N` passing)**.
- **✅ Checkpoint M2:** Target project builds cleanly for any chosen target language, native tests run and fail on stubs (`RED baseline`), and Savant call #2 confirms **`cached_tokens > 90%`**!

---

### Milestone 3 — Stage 3 Parallel Multi-Agent Lowering + Live `query_global_oracle()` *(~35 min)*
- [ ] **Step 3.1:** Partition `feature_ir.modules` into topological DAG waves (`Wave 0`, `Wave 1`, ...) and build self-contained `~5K`-token `WorkOrder` prompts for each module (including `cross_language_shift_notes`, locked types, completed dependency interfaces, human-test edge cases, and git hazards).
- [ ] **Step 3.2:** Run parallel workers per wave with the `query_global_oracle(question)` tool wired directly to Savant's warm-cached 4M session, broadcasting every Q&A live over the `EventBus`.
- [ ] **Step 3.3:** After each wave, run `UniversalToolchainRunner.build()` and `run_tests()`:
  - Stream live `test_progress` (`0/N → ... → N/N GREEN`).
  - Self-heal local compiler/type errors with the worker (up to 2 attempts); escalate persistent or cross-module failures to **Savant 1.4 (`high` effort, warm cache)** for global diagnosis and patching.
- **✅ Checkpoint M3:** End-to-end pipeline takes a multi-module project from `0 / N RED` to **`N / N GREEN`** automatically!

---

### Milestone 4 — Stage 4 Universal Behavioral Equivalence & Speedup Verifier *(~25 min)*
- [ ] **Step 4.1 (`stage4_equivalence.py`):** Generate the thin stdin/stdout JSON oracle wrappers in **both** the source language and target language according to `feature_ir.equivalence_contract` and `ToolchainSpec`.
- [ ] **Step 4.2:** Pipe `vectors.json` (plus timed benchmark iterations) through `source_toolchain.oracle_cmd` and `target_toolchain.oracle_cmd`, comparing canonicalized JSON outputs and wall-clock `elapsed_ms`.
- [ ] **Step 4.3:** If any vector diverges, send the exact input + source oracle output + target output diff back to Savant's cached 4M session to patch and re-verify until **100% behavioral parity** is reached.
- **✅ Checkpoint M4:** `equivalence_report.json` verifies **100% output equivalence** across languages with real wall-clock latency comparison.

---

### Milestone 5 — Interactive SubMigrate Web Studio + FastAPI Server *(~35 min)*
- [ ] **Step 5.1 (`api/app.py`):** Implement all FastAPI + WebSocket endpoints (`/api/toolchains`, `/api/migrations`, `/ws/migrations/{id}`, `/ir` edit & approve, `/oracle` live 4M chat, `/remigrate`, `/equivalence`, `/files`, `/export.zip`).
- [ ] **Step 5.2 (`studio/index.html` + `app.js` + `styles.css`):** Build the full interactive dark-mode **SubMigrate Studio** web app:
  1. **Universal Launchpad Modal/Header:** Repo URL or local path input, auto-detected source badge, **Any Target Language + Framework** selector (dropdown presets + custom free-text stack), Worker LLM selector, and `Auto-Pilot` vs `Interactive IR Review` toggle.
  2. **6 Live Telemetry KPIs:** `4M Context Packed`, `Cache Hit % ($0.01/1M)`, `Native Target Tests (X/N)`, `Equivalence Parity %`, `Runtime Speedup ×`, `Total Savant Spend $`.
  3. **Interactive Feature-IR & DAG Workspace:** Click any node to view/edit its Behavioral Spec, Cross-Language Shift Notes, or trigger **Re-Migrate Module**; live status animations during execution.
  4. **Split-Pane Source ↔ Target Code Explorer & Live Compiler Terminal:** Side-by-side syntax-highlighted code comparison across any language pair + live build/test output.
  5. **Live Savant 4M Oracle Panel (Agent Feed + Interactive User Chat):** Watch workers query Savant in real time **AND** type your own questions directly to Savant's 96%-cached 4M session!
  6. **1-Click Equivalence Benchmark, Replay Mode & Export ZIP.**
- **✅ Checkpoint M5:** `uv run submigrate studio` opens `http://localhost:8765`, launches a migration directly from the browser UI, streams live DAG + Oracle + test updates over WebSocket, answers interactive user questions in the 4M Oracle chat, and exports a clean `.zip`.

---

### Milestone 6 — Multi-Language Real-Repo Verification & Hardening *(~40 min)*
- [ ] **Step 6.1:** Run a full live flagship migration through **SubMigrate Studio** on a real open-source repository (`1.5M–2.8M` packed tokens including full tests + `git log -p` + target docs)—e.g., `Python → Rust` or `Python → Go`—verifying `>90%` warm prompt-cache hits, `100%` passing native tests, and `100%` behavioral equivalence.
- [ ] **Step 6.2:** Run a **second distinct language pair** (e.g., `JavaScript/TypeScript → Rust` or `Python → TypeScript` or `Go → Rust`) and save both verified output workspaces under `examples/` so judges immediately see **true Any-Language → Any-Language capability** backed by real passing compiler & equivalence artifacts!
- **✅ Checkpoint M6 (FEATURE FREEZE — Target: 12:20 PM IST):** Web Studio + CLI both work cleanly across multiple language pairs with real verified `subq-savant-1.4` telemetry.

---

### Milestone 7 — README, 45s Studio Demo Video, X Post & Contest Form *(~35 min — Finish by 1:10 PM IST!)*
- [ ] **Step 7.1 (`README.md`):** Write a razor-sharp visual README showcasing:
  - **SubMigrate Studio** screenshots + Universal Any-to-Any Feature-IR architecture diagram
  - Mandatory section: **"How SubQ Savant 1.4 Is Used & Why RAG / Short-Context Models Fail at Whole-Repo Migration"**
  - Verified multi-language benchmark table (Language Pair, Packed Tokens, Prompt Cache Hit %, Savant Cost \$, Native Tests, Behavioral Parity %, Speedup ×)
  - 2-command quickstart (`uv sync && uv run submigrate studio`).
- [ ] **Step 7.2:** Push public GitHub repository (confirm **Public** visibility in incognito and zero `.env` secrets committed).
- [ ] **Step 7.3:** Record a punchy **45-second screen video** inside **SubMigrate Studio**:
  - `0:00–0:08`: Paste real repo URL in Studio, select target language & coder worker, show `2.4M tokens packed (Tests + Source + Git History + Target Docs) · Zero RAG`
  - `0:08–0:18`: Show lifted universal Feature-IR graph + dynamic `ToolchainSpec` compiling `0/N RED` tests on Turn 1
  - `0:18–0:34`: Watch parallel agents + live `query_global_oracle()` calls hitting Savant (`96% cached @ $0.01/1M`) as tests climb `0/N → N/N GREEN`, plus an instant interactive question in the **4M Oracle Chat**
  - `0:34–0:45`: Click **Run Equivalence Benchmark** → `100% Output Parity · Speedup × · $0.78 total Savant cost`.
- [ ] **Step 7.4:** Post publicly on X with **ALL 4 mandatory items**: (1) public GitHub repo link, (2) 45s Studio demo video, (3) `@subquadratic`, (4) `#BuiltWithSavant #contest`.
- [ ] **Step 7.5:** Submit the official entry form at [subq.ai/contextmax](https://subq.ai/contextmax) **before 1:10 PM IST (11:40 PM PT)** and save a screenshot of confirmation.
