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
| 6 | (M2) Cached tokens count toward the 5M TPM limit? | watch for 429s on back-to-back warm calls | TODO (M2) |
| 7 | (M2) TTFT / duration of cold and warm ~2M-token call | `calls/NNN-*.json` ttftMs / durationMs | TODO (M2) |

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
