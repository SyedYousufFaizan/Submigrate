# SubMigrate TUI: implementation plan

An interactive terminal app, like Claude Code or Codex: type `submigrate`, the app takes over the terminal, and you start migrations, watch them live, inspect modules and talk to Savant without leaving it.

This file is the full plan for milestone **M8** in [`PLAN.md`](PLAN.md). The decision to use OpenTUI is recorded in [`DECISIONS.md`](DECISIONS.md).

---

## 1. Goal and non-goals

**Goal:** a full-screen terminal front end to the existing pipeline. It reuses `packages/core` (the stages) and `packages/schemas` (events and `reduce()`), and adds only UI code plus one small refactor.

**In scope (v1):**
- Opening the app: `submigrate` with no arguments in a terminal, or `submigrate tui [runId]`.
- Live view of a run: stage, modules, tests, Savant calls, cost and cache rate, parity and speedup.
- Starting and controlling runs from an input box with slash commands.
- Plain-text questions to Savant (`ask`), with the answer shown in the feed.
- Replay of a finished run from its `events.jsonl`, at no API cost.
- A single `submigrate` executable built with `bun build --compile`.

**Not in v1:**
- **Agent mode,** where a fast model reads free text and drives the pipeline as tools. It gets its own plan after v1 and needs a Claude key (see §9).
- Editing code inside the TUI. The app shows files and diffs; editing happens in `$EDITOR`.
- Windows support, until it is checked (see §3).

**Unchanged:** every existing command (`run`, `lower`, `verify`, `--json`, …) keeps its current behaviour and output. Scripts and CI never load the TUI.

---

## 2. Library: OpenTUI

| Package | Version | Use |
|---|---|---|
| `@opentui/core` | **0.9.19, pinned exactly** | renderer, layout, input, native Zig core |
| `@opentui/react` | **0.9.19, pinned exactly** | React reconciler; needs React ≥ 19.2 |
| `react` | ^19.2 | already used by the Studio |

- OpenTUI is TypeScript on top of a prebuilt native library written in Zig. npm installs that library as a per-platform package. We never need Zig installed.
- It reaches the native library through `bun:ffi` (C ABI). It needs Bun ≥ 1.3.14; we use 1.4.2. It also supports Node ≥ 26.4.
- We write components in React, so the Studio's structure (header, KPI bar, feed, module list) carries over.

**Why not Ink:** Ink is pure JavaScript and more mature, but OpenTUI renders faster, has richer layout, and is built around Bun. Ink stays the fallback (see §3).

---

## 3. Risks and how we contain them

| Risk | What we do |
|---|---|
| **Bun's Zig → Rust port** (2026). When the Rust build becomes the default on macOS, `bun:ffi` could regress. Bun's docs still call `bun:ffi` experimental. | Pin the Bun version in `package.json` (`packageManager`) and in CI. Before upgrading Bun, run the TUI smoke test (§7). What Bun itself is written in does not matter to OpenTUI; only `bun:ffi` does. |
| **OpenTUI is pre-1.0**; its API can change between releases. | Exact version pins, no `^`. Upgrade on purpose, in its own commit, with the smoke test. |
| **The native library must be bundled** into the single executable. | Check it first (step T0), before building anything else. If it fails, ship the TUI as `bun apps/tui/...` until it works. |
| **Windows** is unverified. | Check it in T6; until then, the README lists macOS and Linux only. |
| **OpenTUI is abandoned** or blocked by a bug. | All logic stays outside the components (§4). Switching to Ink means rewriting only `apps/tui/src/components/`. |
| **Stray stdout output corrupts the screen.** | Nothing in `packages/core` writes to stdout (enforced by a test, §7). The TUI captures `console.*` into the feed while it runs. |

---

## 4. Architecture

### 4.1 Where the code lives

```
apps/
  cli/      commander commands; `submigrate` with no args opens the TUI (lazy import)
  server/   HTTP API for the Studio (unchanged)
  studio/   React in the browser (unchanged)
  tui/      NEW
    package.json        @submigrate/tui, depends on @opentui/core, @opentui/react, react
    src/
      index.tsx         startTui(opts): creates the renderer, mounts <App/>, restores the terminal on exit
      app.tsx           layout: header, feed, side panel, input bar, overlays
      store.ts          ViewState + UI state; feed(event) → reduce(); subscribers (plain TS, no OpenTUI)
      controller.ts     owns the current Run: start/resume/cancel stages, ask Savant, attach/replay (plain TS)
      commands.ts       parses "/verify --loose-errors" into a typed command (plain TS)
      keys.ts           keybinding table (plain TS)
      components/       Header, KpiBar, Feed, ModuleList, Detail (file / tests / diff / IR / equivalence),
                        InputBar, ConfirmDialog, HelpOverlay, RunPicker
packages/
  core/     + pipeline/orchestrate.ts (moved from apps/cli/src/stages.ts, see 4.3)
            + events tail helper (moved from apps/server, see 4.4)
  schemas/  view.ts: reduce(), kpis(), terminalLine(), formatters, shared by CLI, Studio and TUI
```

Rule: `store.ts`, `controller.ts`, `commands.ts` and `keys.ts` never import OpenTUI. Components only read the store and call the controller.

### 4.2 Data flow

```
 input bar: "/migrate <repo> --to go"          Savant · workers · go test
        │                                              │
        ▼                                              ▼
 commands.ts ─▶ controller.ts ─▶ core orchestrate ─emits─▶ run.events (EventBus)
                                                           │ subscribe()
                                                           ▼
 OpenTUI components ◀── store (ViewState) ◀── reduce() in schemas/view.ts
```

- **Live run started in the TUI:** the controller calls the core directly in the same process and subscribes to `run.events`.
- **Run started elsewhere** (another terminal, or the Studio): the controller follows `runs/<id>/events.jsonl` with the shared tail helper.
- **Replay:** the controller reads `events.jsonl` and feeds events into the store with their original timing, scaled (1×, 5×, 20×, instant).

All three paths end in the same `store.feed(event)`, so the UI cannot tell them apart.

### 4.3 Refactor: orchestration moves into core

`apps/cli/src/stages.ts` (`planStages`, `runStages`) holds the logic that decides which stage runs next. The TUI must not import from `apps/cli`, so:

1. Move it to `packages/core/src/pipeline/orchestrate.ts`. `apps/cli/src/stages.ts` re-exports it, so CLI code and tests keep working.
2. Make the two terminal-bound parts injectable:
   - `log(line)`: already a callback.
   - **The review pause** currently spawns `$EDITOR` with `stdio: "inherit"`. It becomes a hook, `onReview(irPath): Promise<void>`. The CLI passes today's editor behaviour. The TUI suspends its renderer, opens the editor, then resumes. A later version could show the IR inside the app instead.
3. Add cancellation: an `AbortSignal` option, checked between stages, between lower waves and module attempts, and between verify rounds. It is also passed to `fetch` for Savant calls. The TUI binds it to Ctrl-C: the first press cancels the run, a second press quits.
4. Behaviour check: CLI output for `run`, `lower` and `verify` is byte-identical before and after (§7).

### 4.4 Shared events tail

`apps/server` already follows `events.jsonl` every 500 ms for runs it did not start. That helper moves to `packages/core` (for example `events-tail.ts`) and is used by both the server and the TUI.

### 4.5 TypeScript and JSX

The Studio uses React DOM's JSX; OpenTUI's React binding has its own intrinsic elements (`<box>`, `<text>`, `<input>`, `<scrollbox>`). Checked in T0: one TypeScript program handles both when every `.tsx` file in `apps/tui` starts with the pragma `/** @jsxImportSource @opentui/react */`. So there is no separate tsconfig, and `bun run typecheck` covers the TUI as it is.

### 4.6 How the CLI opens it

In `apps/cli/src/index.ts`:
- No arguments, stdin and stdout are terminals, no `--json`, no `--yes` → `await import("@submigrate/tui")`, then `startTui({ runsDir, runId?: latest unfinished })`.
- No arguments but not a terminal → print help, as today.
- New command `submigrate tui [runId] [--replay] [--speed 5]` opens it explicitly.

The import is dynamic, so the native library loads only when the TUI opens.

---

## 5. What the user sees

### 5.1 Layout (minimum 80 × 24; the side panel hides below 100 columns)

```
┌ SubMigrate · jmespath.py → go · LOWER wave 3/5 ─────────── $0.84 · cache 96% · 12m ┐
│ tests 39/59 ▕██████████████░░░░░▏  fixtures —   parity —   speedup —              │
├───────────────────────────────────────────────────────────┬────────────────────────┤
│ ▸ WAVE 3  parser, functions                               │ MODULES                │
│   ⇢ parser asks Savant: "Is the comparator left-assoc…"   │ ✓ lexer       16/16    │
│   ⇠ Savant 97% cached · $0.02 · 8.1 s: "Yes, parser.py…"  │ ✓ ast          4/4     │
│   ✎ functions wrote functions.go                          │ ● parser       9/14    │
│   $ go test -count=1 -json ./...                          │ ● functions    3/12    │
│ ▸ TESTS 31/59 → 39/59                                     │ ○ api          0/6     │
│                                                           │ ○ compliance   0/7     │
├───────────────────────────────────────────────────────────┴────────────────────────┤
│ › ask Savant, or /help                                                              │
└ ⏎ send · ↑↓ history · tab panel · ctrl-c cancel run · ? keys ───────────────────────┘
```

- **Header:** pair, current stage and wave, Savant cost, warm cache hit %, elapsed time. All of it comes from `kpis()` in `view.ts`.
- **KPI row:** tests, fixtures, parity, speedup.
- **Feed:** one line per important event, from `terminalLine()`, the same text the CLI prints. Savant answers expand on Enter.
- **Side panel:** modules with status and test counts. Enter opens the **Detail** view: the module's file, its test results, its diff against the stub, and the Savant calls that touched it. Other tabs: IR, equivalence report.
- **Input bar:** slash commands, or plain text for `ask`.

### 5.2 Commands

| Command | Does | Calls |
|---|---|---|
| `/migrate <repo> --to <lang> [--worker k] [--review]` | create a run and run every stage | `createRun` + `orchestrate` |
| `/open <runId>` · `/runs` | switch to another run, or pick one from a list | `openRun`, list `runs/` |
| `/resume` | continue from the first unfinished stage | `orchestrate` |
| `/lift` · `/red` · `/lower` · `/verify [--loose-errors] [--regenerate-oracles]` | run one stage again | `orchestrate({from, to, force})` |
| `/cancel` | stop the running stage at the next safe point | `AbortController.abort()` |
| `/status` | stages, modules and totals in the feed | `run.state` |
| `/diff <module>` · `/file <path>` | open the Detail view | workspace files |
| `/replay [speed]` | replay this run's events | `events.jsonl` |
| `/export <dir>` | copy the run | `copyRunFolder` (moved to core) |
| `/help` · `/quit` | | |
| plain text | one question to Savant about the original code | `askOracle` |

**Cost guard:** before `/migrate` and before any stage that calls Savant, a confirm dialog shows the estimate and today's spend. It follows the PLAN rule: ask when a run would cost more than $10, or the day's spend would pass $40.

### 5.3 Keys

| Key | Action |
|---|---|
| Enter | send the input; on a feed line or module, open it |
| ↑ / ↓ | input history; in a list, move the selection |
| Tab / Shift-Tab | move focus: input → feed → modules |
| Esc | close the Detail view or overlay; focus the input |
| Ctrl-C | cancel the running stage; a second press within 2 s quits |
| Ctrl-L | redraw |
| `?` (input empty) | key help |

---

## 6. Steps

Each step ends with a gate. Commit and push after each step, following `CLAUDE.md` (`(type) plain sentence`, `bun run typecheck && bun test` first).

### T0: Spike: OpenTUI runs and bundles (no API cost) ✅ done 2026-12-19, findings in `API_NOTES.md`
- Add `apps/tui` with pinned `@opentui/core` and `@opentui/react` (JSX set up as in 4.5).
- `startTui()` draws a box with "SubMigrate" and exits cleanly on `q` or Ctrl-C, restoring the terminal.
- Check `bun build --compile` on macOS arm64: does the binary start in a fresh shell, from a different folder, with `node_modules` out of reach?
- Write the findings to `docs/API_NOTES.md`.

**Gate:** `bun run typecheck` passes for both programs. The compiled binary draws the box and exits cleanly. If compiling fails, the reason is recorded and T6 plans around it.

### T1: Replay viewer (no API cost) ✅ done 2026-12-19
- `store.ts`, the controller's replay path, Header, KpiBar, Feed, ModuleList.
- `submigrate tui <runId> --replay [--speed 5]`.

**Gate:** replaying `jmespath-py-go-20261219-101436` ends on the same numbers as the run's reports (`tests-final.json`, `fixtures.json`, `equivalence_report.json`; `submigrate status` still shows the RED baseline): tests 60/60, fixtures 901/901, parity 59/59, speedup 2.57×, Savant $1.26. The layout holds at 80×24 and 200×60 and while the terminal is resized.

### T2: Orchestration refactor (no UI change) ✅ done 2026-12-19
- Steps 1–4 from 4.3, plus the events tail helper (4.4) and `copyRunFolder` moved into core.
- Tests: the existing `stages.test.ts` still passes. New tests cover `onReview`, abort between waves, and abort during a Savant call.

**Gate:** `bun test` is green. A recorded `lower` and `verify` on the toy test language produce the same CLI output as before the refactor.

### T3: Live runs from the TUI ✅ done 2026-12-19
- `commands.ts` with full parsing and error messages; the controller's live and attach paths; ConfirmDialog; `/cancel`; Ctrl-C handling; the review pause through `onReview`.
- `submigrate` with no arguments opens the TUI (4.6).

**Gate:**
- `/migrate` on a small repo runs pack → lift from the TUI. Its `events.jsonl` has the same event types and order as the same run from the CLI.
- `/cancel` during lower stops at the next safe point; `/resume` continues it.
- A run started from the CLI in another terminal shows up live through attach.

### T4: Input and chat with Savant
- The input bar: history, multi-line with Shift-Enter, a "thinking…" state while a Savant call runs (Savant can take minutes).
- Plain text → `askOracle`; the answer card shows cached %, cost and time, and expands on Enter.

**Gate:** a real question on the jmespath run gets an answer card with real usage numbers.

### T5: Detail views
- The module file with syntax highlighting. Use OpenTUI's code view if it fits; otherwise reuse the Studio's `highlight.tsx` token logic.
- The diff against `stubs/`, per-test results from `reports/tests-final.json`, the IR view, the equivalence report with mismatches.

**Gate:** every module of the jmespath run opens, and its diff and test list match the files on disk.

### T6: Packaging and polish
- A `build:bin` script, `bun build --compile apps/cli/src/index.ts --outfile dist/submigrate`, that includes the TUI.
- `NO_COLOR` and terminals without true color, the help overlay, an error screen for crashes that restores the terminal first, and a check on Linux (and Windows, if feasible).
- README section "Terminal app".

**Gate:** `dist/submigrate` opens the TUI, and `dist/submigrate status` still prints plain text. The README is updated.

---

## 7. Testing

- **Plain logic** (`store`, `commands`, `keys`, `controller` with a fake run): ordinary `bun test` files in `apps/tui/test/`. This is where most of the tests go.
- **Components:** render to an offscreen buffer and assert on the text. Use OpenTUI's test renderer if it has one (check in T0); otherwise use the core renderer with a fixed size. Only a few smoke tests per component.
- **Guard test:** fails if any file in `packages/core/src` calls `console.log` or writes to `process.stdout`.
- **CLI regression:** a recorded CLI transcript for the toy language, compared before and after T2.
- **Upgrade smoke test** (before any Bun or OpenTUI upgrade): typecheck, `bun test apps/tui`, replay T1's run in a compiled binary.
- **Manual checklist** per step: resizing, Ctrl-C at each stage, a tiny terminal, `NO_COLOR`, light and dark themes.

---

## 8. Who builds what (subagents, per `CLAUDE.md`)

| Step | Agent |
|---|---|
| T0 spike | sonnet, high |
| T1 replay viewer, T4 input/chat, T5 detail views | sonnet, xhigh (UI design) |
| T2 orchestration refactor, T3 live runs and cancellation | sonnet, xhigh (pipeline orchestration) |
| Tests for each step | sonnet, medium or high |
| Moving files, renames, README text | haiku |

The coordinating agent reviews the work, runs the gates and makes every commit. Parallel work: T1 and T2 can run at the same time; T3 needs both.

---

## 9. After v1: agent mode (separate plan)

Free text like "migrate this to Rust but keep the error messages identical" or "why did compliance fail?" goes to a fast controller model. That model calls the pipeline as tools: run a stage, read a file, ask Savant, rerun tests. It asks before anything costly. It needs an `ANTHROPIC_API_KEY` and its own plan file once v1 ships.

---

## 10. Open questions

1. Should `submigrate` with no arguments open the latest unfinished run, or a start screen with the run list? (Plan default: the latest unfinished run, if one exists; otherwise the start screen.)
2. Should the TUI and the Studio be able to drive the same run at the same time, or should a run be locked to whoever started it? (Plan default: one driver; any number of viewers.)
3. Should we keep a Node fallback (OpenTUI supports Node ≥ 26.4), or stay Bun-only? (Plan default: Bun-only.)
