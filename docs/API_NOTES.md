# SubQ API notes (verified against the real API)

Answers to SPEC §9.6. Fill in from real responses only.

> Verified 2026-12-19 10:25 IST with `bun run submigrate ping --probe` (model `subq-savant-1.4`; worker `savant-low` because no Claude key is set).

| # | Question (SPEC §9.6) | How the probe answers it | Answer |
|---|---|---|---|
| 1 | Streaming works and returns usage in the last chunk | `ping` (streaming): "usage" line is non-empty; "usage keys" lists the raw field names | Yes. A streamed `pong` came back with usage on the last chunk (prompt 172, completion 28, reasoning 24). Time to first token was 0.89–1.43 s. Non-streaming calls return usage too. |
| 2 | Exact field names for cached and reasoning tokens | `ping` "usage keys" (flattened key paths, e.g. `prompt_tokens_details.cached_tokens`) | `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`. These are the primary names `mapUsage` already reads. |
| 3 | Does `completion_tokens` already include reasoning tokens? | probe `max_tokens=60`: if completion_tokens ≤ 60 while reasoning_tokens > 0, reasoning is included → keep `reasoningSeparate=false` in `savantCost` | Yes. With a cap of 60, `completion_tokens` was 60 and `reasoning_tokens` was 38–60, so reasoning tokens are included. Keep `reasoningSeparate=false`. |
| 4 | `max_tokens` vs `max_completion_tokens` accepted | probe lines `max_tokens=60` / `max_completion_tokens=60` (accepted or HTTP error) | Both are accepted (`finish_reason=length`, 60 tokens). |
| 5 | Tool calling on `subq-savant-1.4` (savant-low worker) | probe "tool calling (savant-low)" — runs the real OpenAICompatWorker loop with one trivial tool | Works. The real savant-low loop called the tool once with `{"n":42}`, then replied `done` in 2 turns. |
| 6 | (M2) Cached tokens count toward the 5M TPM limit? | watch for 429s on back-to-back warm calls | No 429s seen. Lift (1.74M tokens) and red (1.75M tokens, 99.3% cached) ran back to back about 7 minutes apart. Back-to-back warm calls are still untested. |
| 7 | (M2) TTFT / duration of cold and warm ~2M-token call | `calls/NNN-*.json` ttftMs / durationMs | Cold lift at 1,740,609 tokens, effort high: first token after 707 s, done at 859 s, $0.21. Warm red at 1,750,933 tokens (1,738,880 cached), effort high: first token after 267 s, done at 360 s, $0.03. |

Non-streaming usage presence is also probed ("non-streaming usage"); if streaming never returns usage, set `SUBQ_STREAM=false`.

## Implementation assumptions until verified
- Usage mapping (`core/providers/savant.ts → mapUsage`): `prompt_tokens`, `prompt_tokens_details.cached_tokens`
  (fallbacks: `prompt_cache_hit_tokens`, `cached_tokens`), `completion_tokens`,
  `completion_tokens_details.reasoning_tokens` (fallback: `reasoning_tokens`).
- Cost: reasoning tokens are assumed to be **included** in `completion_tokens` (OpenAI convention), so they are not billed twice.
- TTFT counts the first non-empty `delta.content`, `delta.reasoning_content` or `delta.reasoning`.

## Pack breakdown — jmespath.py → Go (M1 gate, 2026-12-19 10:14 IST)

Cache key `submigrate-jmespath-py-go-708e82abfeab` · sha256 `708e82abfeab92e7…` · identical across two concurrent fresh packs (runs `jmespath-py-go-20261219-101436` and `-101436-2`).

| Section | Files | Est. tokens | Bytes |
|---|---|---|---|
| 1 Human tests | 25 | 47,045 | 169,361 |
| 2 Source | 37 | 30,317 | 109,139 |
| 3 Git history | 477 of 477 commits | 474,020 | 1,706,471 |
| 4 Go reference | 351 | 1,026,229 | 3,694,421 |
| **Total** | | **1,577,651** | 5,679,541 (5.42 MiB) |

Reference pack: docs_corpus/go.md 6,001 · Go stdlib source (349 files) 937,899 · Go language spec 82,311.
Estimates use bytes ÷ 3.6. The real `prompt_tokens` from the first Savant call (M2) is the number to quote; if it lands below 1.5M, the only relevant material left to add is more Go stdlib / source-language runtime reference.

## M2 real run: jmespath.py → Go (2026-12-19, run `jmespath-py-go-20261219-101436`)

| Call | Prompt tokens | Cached | Output (reasoning) | First token | Total time | Cost |
|---|---|---|---|---|---|---|
| 001 lift (cold) | 1,740,609 | 0% | 67,101 (51,239) | 707 s | 859 s | $0.208 |
| 002 red (warm) | 1,750,933 | **99.3%** | 31,842 (20,929) | 267 s | 360 s | $0.035 |

- The real token count is about 10% above the bytes ÷ 3.6 estimate (1,577,651). A better ratio for this mix is about 3.26 bytes per token.
- A cold call this size waits about 12 minutes before the first token. Use long timeouts and show a "waiting for Savant" line in the CLI and Studio.
- The cache works on the first try: the packed prefix is byte-identical between calls.

## M3 real run: LOWER, same run (2026-12-19, 14:51–16:10 IST)

| Calls | Effort | Prompt tokens each | Cached | First token | Total time | Cost each |
|---|---|---|---|---|---|---|
| 003 chat (`ask`, first call after about 2 h idle) | low | 1,738,995 | **0%** | 86 s | 91 s | $0.176 |
| 004–005 oracle (worker questions) | low | ~1.739M | **100%** | 51–81 s | 55–85 s | $0.020 |
| 006–017 worker (`savant` worker, one call per module attempt) | low | ~1.742–1.748M | 99.5–100% | 10–372 s | 11–391 s | $0.018–0.032 |
| 012 escalation (first high-effort call in about 2.5 h) | high | 1,756,779 | **0%** | 125 s | 129 s | $0.177 |
| 015 escalation (about 25 min after 012) | high | 1,741,606 | 99.8% | 534 s | 671 s | $0.042 |

- **The cache expires.** It was cold again about 2 h after the last call.
- **It looks separate per effort level.** Low-effort calls were 100% cached while the next high-effort call was 0%, and the high-effort call after that was warm again. Keep runs on one effort level where possible, or expect one cold call (about $0.18) per effort level.
- **Most of the wait is not reading the prompt.** A warm, low-effort call that writes about 40 lines finished in 11–13 s. Ones that wrote a whole module took 2–6 min, so the time tracks the output and reasoning, not the 1.7M-token prompt.
- **Workers:** a `savant-low` tool-loop turn (no archive, conversation resent each turn) took 1–5 min, so a module needed 15–30+ min. The `savant` worker (one warm call that returns the whole file) did most modules in 2–5 min at about $0.02.
- **Savant's file formats vary.** Answers used `=== FILE: x ===` with and without the closing `===` on the footer, a `FILE: x` line followed by a code fence, or a bare code fence. One duplicate block elided code (`... (as above …)`). The parser now accepts all of these and ignores elided files.
- **Result:** 59/59 tests passing. Savant spend for the whole run, from pack to green, is **$0.98** over 20 calls, including the calls wasted while these format issues were found. The `savant-low` workers of the first attempt cost another $0.02.

### Original fixtures phase (same run, 16:28–16:36 IST)

| Call | Effort | Cached | Total time | Cost | Result |
|---|---|---|---|---|---|
| fixtures (list the fixture files and write the Go runner test) | low | 98.6% | 121–136 s | $0.02 | 17 fixture files, one runner test that builds on the first try |
| fixture-fix (failing cases plus all module files) | low | 98.6% | 64–74 s | $0.02 | fixed `functions.go`; first run 902 → 911/911, second run (stricter JSON comparison) 900 → 901/901 |

- **The first runner compared values "the Python way"**, so a Go nil list counted as `[]`. The prompt now asks for a JSON round trip ("what a user sees"), and that caught `sort([])` returning `null`.
- **The runner skips the 10 benchmark cases that also have a result** (Python runs those). An independent `Search()` harness passes all 911 unique cases. Python's own suite counts 920 because it walks `tests/legacy` twice.

## M4 real run: VERIFY (same run, 17:04–17:18 IST)

| Call | Effort | Cached | Total time | Cost | Result |
|---|---|---|---|---|---|
| oracles (both oracle programs) | low | **0%** (about 35 min after the last low-effort call) | 335 s | $0.19 | both programs worked on the first try, with no heal |

- **The cache can expire within 35 minutes.** An earlier gap of about 2 h was also cold. Plan for runs that pause more than about 30 minutes to start cold again.
- **Timing pitfall:** the first verify ran both oracles at the same time, and Go looked 0.86× (slower). Run one after the other, they measure Python 12.7–12.8 ms and Go 4.6–5.1 ms for 59 vectors × 50 iterations, so 2.6×. Verify now runs them in sequence, 3 times each, and reports the median.
- Total Savant spend for the whole jmespath run, pack → lift → red → lower → fixtures → verify: **$1.26 over 25 calls**.

## M8 T0: OpenTUI spike (2026-12-19, macOS arm64, Bun 1.4.2)

| Check | Result |
|---|---|
| Install `@opentui/core` and `@opentui/react` 0.9.19 | ✅ Bun pulls the native package `@opentui/core-darwin-arm64` (`libopentui.dylib`, 6.9 MB). No Zig toolchain needed. Harmless warning: OpenTUI declares a TypeScript peer older than our 7.1. |
| One tsconfig for the Studio (React DOM) and the TUI | ✅ Works when every TUI `.tsx` file starts with `/** @jsxImportSource @opentui/react */`; no second tsconfig |
| Component tests | ✅ `testRender` from `@opentui/react/test-utils`: `captureCharFrame()` gives the screen as text, `mockInput` presses keys. Pressing Escape and then another key straight away reads as Alt+key, as in a real terminal, so tests press one key per renderer. |
| `bun build --compile apps/cli/src/index.ts` | ✅ 845 modules, about 0.2 s, an **80 MB** binary. OpenTUI imports its dylib with `{ type: "file" }`, so it is embedded. |
| The binary without `node_modules` | ✅ With the installed `libopentui.dylib` renamed away, the binary run from another folder still draws the screen, so it uses its embedded copy |
| Real terminal (a pty through `script`) | ✅ Enters the alternate screen, draws the box, quits on a real `q` keypress, restores the terminal (`?1049l`, cursor shown), exit 0. Plain commands (`--help`, `--version`) start in about 150 ms, and OpenTUI is not loaded for them. |
| Not checked yet | Linux, Windows, and a binary built on one OS running on another (T6) |

## M8 T3 paid check: `/migrate` from the TUI (2026-12-19, python-slugify → Go)

| Step | Result |
|---|---|
| `/migrate https://github.com/un33k/python-slugify --to go --review` typed in the TUI, confirmed with `y` | ✅ pack ran live on screen: 8 test files, 36 source files, 1,301,251 est. tokens, 2.2 s |
| Lift, first try (high effort, cold) | Savant took **724 s to first token**. The test script quit at 905 s, which cancelled the call cleanly: lift was marked failed "run cancelled" and could be resumed. The cut-off call returned no usage figures, so its cost is unknown (if SubQ charged for the prompt, about $0.13). |
| Retry | `HTTP 401: API key is not active`, fixed when the human updated the key |
| Lift, after the key update (CLI `lift`, cold) | ✅ 1,434,090 tokens, 0% cached, **$0.17**, 465 s → 8 modules, 4 waves, 57 vectors, go preset |
| TUI opened on the run afterwards | ✅ shows the cancelled and the successful lift, `/status` and `/quit` work (exit 0, terminal restored) |

- Cold lift time varies a lot: 148 s (jmespath, morning), 465 s, and more than 900 s on the same day. The TUI and CLI must not assume a call is stuck before about 15 minutes.
- In scripted pty tests, keystrokes sometimes did not reach the TUI when it was started through `bun run submigrate`. Started as `bun apps/cli/src/index.ts`, it always worked. Not seen in a real terminal; to be checked by hand.
