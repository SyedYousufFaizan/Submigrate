# SubMigrate

SubMigrate moves a codebase from one programming language to another. It uses **SubQ Savant 1.4** (4M-token context) as a "global oracle": the whole project goes into one cached prompt, meaning its tests, source, full git history and the target language's reference docs. Coder workers then write the new code module by module and ask Savant whenever they need the big picture.

It is built CLI-first in TypeScript (Bun). The web Studio is a view over the same run folders, and a desktop app is planned from the same codebase.

## Pipeline

| Stage | What happens | Status |
|---|---|---|
| 0 PACK | Bundle tests, source, `git log -p` and target-language reference into one prompt prefix. The prefix is byte-identical between runs, so it caches. | ✅ working |
| 1 LIFT | Savant reads everything once and writes a feature IR (modules, dependencies, behaviour contracts) plus test vectors | ✅ **ran for real** (numbers below) |
| 2 RED | Stubs plus native tests in the target language. The project compiles with 0/N tests passing | ✅ **ran for real**: the Go project builds and 1/59 tests pass at the start |
| 3 LOWER | Workers code each module wave by wave, ask Savant questions, fix their own build and test failures, escalate to Savant, and fall back to the best compiling version. Then the original project's data-driven test fixtures run against the new code, and Savant fixes what fails. | ✅ **ran for real**: **59/59 unit tests, and all 911 original test cases** |
| 4 VERIFY | Savant writes a small "oracle" program for the original and one for the migrated code. Both run the same test vectors; the results are compared and both are timed in-process. | ✅ **ran for real**: **59/59 vectors match, Go 2.6× faster than Python** |

## Real numbers so far (nothing faked)

**Pack: jmespath.py → Go** (`submigrate pack https://github.com/jmespath/jmespath.py --to go`)

| Section | Files | Est. tokens |
|---|---|---|
| Tests | 25 | 47,045 |
| Source | 37 | 30,317 |
| Git history | all 477 commits | 474,020 |
| Go reference (stdlib source + language spec + idiom sheet) | 351 | 1,026,229 |
| **Total** | | **1,577,651** (5.42 MiB) |

Two packs run at the same time give the same cache key and the same SHA-256 hash, so the prefix is deterministic.

**Lift: first real Savant call** (`submigrate lift`)
- **1,740,609 real prompt tokens** in one call (0% cached, since it was the first call), plus 67,101 output tokens, of which 51,239 were reasoning
- Cost **$0.21**. First token after 707 s, finished at 859 s.
- Result: **8 modules in 6 dependency waves** (errors, ast → lexer, functions → interpreter → parser → api → compliance) and **59 test vectors**, validated against the schema

**Red: second Savant call, same prefix** (`submigrate red`)
- **99.3% of the prompt came from cache** (1,738,880 of 1,750,933 tokens), so it cost **$0.03** instead of about $0.21
- Savant wrote 17 Go files: 8 modules, each with a stub file and a test file. `go build` passes and **59 tests** run.
- Starting score is **1/59**. The one test that passes only checks a version constant, which can't be stubbed. Everything else fails until workers write the code.
**Lower: workers write the code** (`submigrate lower`)
- 6 waves, 8 modules, **59/59 Go tests passing**. Running `go test ./...` by hand in the workspace gives the same 59.
- Each module was written by the `savant` worker: one warm Savant call that sees the whole archive plus the module's work order and returns the finished file. Calls were 99.5–100% cached at about $0.02 each, and took 11 s to 6 min.
- Workers asked Savant questions mid-task, for example "does `subexpression()` take a children list?". Each answer was 100% cached at $0.02, in about a minute.
- Running `lower` again skips every green module and finishes in about 1 s.
- **Original test fixtures:** the 59 unit tests passed, but they are a small sample. Savant found the original's 17 data-driven fixture files (911 JMESPath cases) and wrote a Go runner for them. SubMigrate copied the files in and ran them: 900/901 passed at first. One warm Savant fix call ($0.02) fixed `functions.go`, so now **all 911 original cases pass**. An independent harness that calls `Search()` directly confirms 902/902 compliance cases and 9/9 legacy cases. Earlier versions had two real bugs that the unit tests missed: `type()` registered as taking 0 arguments, and `sort([])` returning `null`. The fixture phase found and fixed both.
**Verify: original vs migrated, side by side** (`submigrate verify`)
- Savant wrote `oracle/submigrate_oracle_source.py`, which calls the original Python library and is kept in the run folder (never the source repo), and `cmd/submigrate_oracle/main.go`, which calls the Go port.
- Both ran the 59 vectors from lift (searches, tokenizing and direct function calls), 50 iterations each. **59/59 results are identical**, including error categories.
- Timing, inside each process (median of 3 runs, one oracle at a time): **Python 12.8 ms, Go 5.0 ms, so 2.6× faster**.
- `git status` in the cloned source repo is still clean.
- Total Savant spend for the whole run, from pack to 59/59: **$0.98** over 20 calls. That includes calls wasted while we found that Savant writes files in several formats.

**SubQ API check** (`submigrate ping --probe`): streaming usage works, cached and reasoning token fields are confirmed, and tool calling works. Details are in [`docs/API_NOTES.md`](docs/API_NOTES.md).

## Quickstart

```bash
bun install
echo 'SUBQ_API_KEY=...' > .env           # workers default to Savant; ANTHROPIC_API_KEY switches them to Claude
bun run submigrate toolchains            # what compilers you have
bun run submigrate ping --probe          # check the API key
bun run submigrate pack https://github.com/jmespath/jmespath.py --to go
bun run submigrate lift <runId>
bun run submigrate red <runId>
bun run submigrate lower <runId>           # workers write the code until the tests pass
bun run submigrate verify <runId>          # original vs migrated on the same inputs, compared and timed
bun run submigrate export <runId> --out ./result
bun run submigrate ask <runId> "how does the lexer handle raw strings?"
bun run studio:build && bun run submigrate studio --runs-dir fixtures --run demo-run
```

The Studio's `demo-run` is **sample data marked FIXTURE**, used to build the UI. It is not a real result.

## Repo layout

- `packages/schemas`: shared zod types, event types and the view reducer
- `packages/core`: config, safe process runner, packer, Savant and worker clients, toolchain presets and test parsers, pipeline stages
- `apps/cli`: the `submigrate` command
- `apps/server`, `apps/studio`: local web server (SSE) and React Studio
- `docs/SPEC.md`, `docs/PLAN.md`, `docs/DECISIONS.md`: what we're building, the milestone plan, and every deviation from the spec

## Tests

`bun run typecheck && bun test` gives 293 passing tests. They use real captured Go and Cargo output for the test parsers, and fake HTTP for the model clients.
