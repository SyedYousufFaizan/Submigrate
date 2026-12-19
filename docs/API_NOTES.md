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
