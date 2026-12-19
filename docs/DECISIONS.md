# Decisions made during the build

One line each: date · who · decision · why.

- 2026-12-19 · integrator · `util/proc.ts` reads PATH/HOME/etc. from `process.env` to build the minimal child environment (exception to "only apps read process.env"; no secrets are read).
- 2026-12-19 · integrator · `runCmd` captures up to 32 MiB per stream (test parsers need full output); events/UI use a 64 KB tail.
- 2026-12-19 · integrator · `rustup` added to the command allowlist (needed to locate rust-src).
- 2026-12-19 · integrator · Config secrets live in a non-enumerable `secrets` field so `JSON.stringify(config)` never includes keys.
- 2026-12-19 · integrator · `createRun` reserves the run folder with a non-recursive mkdir (EEXIST → next suffix) and uses unique tmp names for atomic saves — fixes a collision when two runs start in the same second (found by the M1 parallel-pack gate).
- 2026-12-19 · A2 · Worker interface is `startConversation()` + `send()` (conversation object reused for fix turns) instead of SPEC §10.1 `runToolLoop`; `ToolDef.parse` is a plain validator (wrap zod `safeParse`).
- 2026-12-19 · A2 · Savant calls without a prefix record `cacheKey: ""`; non-streaming calls record `ttftMs: null`. Cost assumes reasoning tokens are included in `completion_tokens` until M0 ping --probe verifies (`reasoningSeparate` flag exists).
- 2026-12-19 · A2 · savant-low worker uses the SDK's 2 retries (not §9.3) and writes no call records.
- 2026-12-19 · A3 · View reducer takes totals only from `totals`/`run_finished` events; context KPI = first real non-ping Savant call (SPEC said "latest").
- 2026-12-19 · A4 · Python target build excludes `.venv` (`compileall -x [.]venv`); Go package clause uses a sanitized identifier; Cargo.toml gets an empty `[workspace]`; TS preset pins typescript ^5.9 + vitest ^3.2; ToolchainRunner never throws on bad commands (returns ok:false); preset merge drops extra Savant manifest files (each logged in `overrides`).
- 2026-12-19 · A5 · Go reference pack extended beyond the SPEC list (Go language spec + encoding/json/v2, text/template, go/* parser packages, etc.) to reach 1.5M est. tokens honestly; `unicode/tables.go` and platform-specific files excluded; TS 7 ships no lib.es20*.d.ts so ts-lib is skipped; read-only git commands ignore global git config for determinism.
- 2026-12-19 · A6 · go.md tells the model to avoid Go 1.23+ APIs because the preset writes `go 1.22` in go.mod.
- 2026-12-19 · integrator · M2 gate: the RED baseline is 1/59, not 0/59. The one passing test, `TestSearchVersion`, checks the constant `Version = "1.1.0"`, and a constant can't be stubbed. RED logs this as a warning, which PLAN M2 allows.
