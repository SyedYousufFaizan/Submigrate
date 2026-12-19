import { describe, expect, test } from "bun:test";
import type { Run } from "@submigrate/core/run";
import type { RunEvent } from "@submigrate/schemas";
import { initialView, reduce } from "@submigrate/schemas/view";
import { attachRenderer, formatEventLine } from "../src/render";

let seq = 0;
function ev<T extends RunEvent["type"]>(type: T, payload: Extract<RunEvent, { type: T }>["payload"]): RunEvent {
  seq += 1;
  return { v: 1, seq, ts: "2026-01-01T00:00:00.000Z", runId: "r1", type, payload } as RunEvent;
}

function events(): RunEvent[] {
  seq = 0;
  return [
    ev("run_started", { input: "/tmp/jmespath.py", target: "go", worker: "claude:claude-opus-5-5" }),
    ev("context_packed", {
      cacheKey: "k-abc",
      estTokens: 2_310_000,
      bytes: 9_000_000,
      sections: [
        { id: 1, title: "tests", estTokens: 100, files: 40 },
        { id: 2, title: "source", estTokens: 200, files: 1203 },
      ],
    }),
    ev("savant_call", {
      n: 1, purpose: "lift", effort: "high", promptTokens: 2_287_114, cachedTokens: 0, completionTokens: 9000,
      reasoningTokens: 0, costUsd: 0.23, ttftMs: 5000, durationMs: 148_000, cacheHitPct: 0,
    }),
    ev("ir_lifted", {
      modules: [
        { id: "lexer", title: "Lexer", wave: 0, dependsOn: [], targetPath: "lexer.go" },
        { id: "parser", title: "Parser", wave: 1, dependsOn: ["lexer"], targetPath: "parser.go" },
      ],
      waves: 2, features: 3, darkCode: 0, vectors: 48,
      toolchain: { language: "go", preset: "go", buildCmd: "go build ./...", testCmd: "go test ./..." },
    }),
    ev("red_baseline", { passed: 0, failed: 71, total: 71 }),
    ev("error", { stage: "red", message: "build never compiled" }),
  ];
}

function foldAll(list: RunEvent[]): (string | null)[] {
  let s = initialView({ runId: "r1" });
  const lines: (string | null)[] = [];
  for (const e of list) {
    lines.push(formatEventLine(e, s, { color: false }));
    s = reduce(s, e);
  }
  return lines;
}

describe("formatEventLine", () => {
  test("plain text for a short run", () => {
    expect(foldAll(events())).toEqual([
      "▸ RUN     /tmp/jmespath.py → go · worker claude:claude-opus-5-5",
      "▸ PACK    2.31M tok est · 1,243 files · key k-abc",
      "▸ LIFT    Savant (cold) 2,287,114 tok · 0% cached · $0.23 · 148 s",
      "          → 2 modules · 2 waves · 48 vectors · go preset",
      "▸ RED     build ok · 0/71 tests passing",
      "✗ ERROR   [red] build never compiled",
    ]);
  });

  test("no escape codes when color is off, and colors when on", () => {
    const list = events();
    const err = list[5]!;
    const s = initialView({ runId: "r1" });
    expect(formatEventLine(err, s, { color: false })).not.toContain("\x1b[");
    expect(formatEventLine(err, s, { color: true })).toContain("\x1b[31m"); // red
  });

  test("events without a line give null", () => {
    seq = 100;
    const e = ev("stage_started", { stage: "lift" });
    const s = initialView();
    expect(formatEventLine(e, s, { color: false })).toBeNull();
    expect(formatEventLine(e, s, { color: false, verbose: true })).toBe("  · stage lift started");
  });
});

/** Just enough of a Run for the renderer: it only touches run.id and run.events.subscribe. */
function fakeRun(): { run: Run; emit: (e: RunEvent) => void } {
  const listeners = new Set<(e: RunEvent) => void>();
  const run = {
    id: "r1",
    events: {
      subscribe(fn: (e: RunEvent) => void) {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    },
  } as unknown as Run;
  return { run, emit: (e) => listeners.forEach((fn) => fn(e)) };
}

describe("attachRenderer", () => {
  test("--json: NDJSON on stdout only, pretty lines on stderr", () => {
    const { run, emit } = fakeRun();
    const out: string[] = [];
    const err: string[] = [];
    const r = attachRenderer(run, { json: true, color: false, out: (l) => out.push(l), err: (l) => err.push(l) });
    const list = events();
    for (const e of list) emit(e);
    r.detach();
    expect(out.length).toBe(list.length);
    for (const [i, l] of out.entries()) expect(JSON.parse(l)).toEqual(list[i]!);
    expect(err.length).toBe(list.length); // every event in this sequence has a pretty line
    emit(ev("log", { level: "info", message: "after detach" }));
    expect(out.length).toBe(list.length);
  });

  test("--quiet: only warnings, errors and the final line", () => {
    const { run, emit } = fakeRun();
    const out: string[] = [];
    attachRenderer(run, { quiet: true, color: false, out: (l) => out.push(l) });
    for (const e of events()) emit(e);
    emit(ev("log", { level: "warn", message: "slow disk" }));
    const totals = { savant: { calls: 1, promptTokens: 10, cachedTokens: 0, completionTokens: 1, reasoningTokens: 0, costUsd: 0.5, warmPromptTokens: 0, warmCachedTokens: 0 }, workers: { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } };
    emit(ev("run_finished", { status: "green", totals }));
    expect(out).toEqual(["✗ ERROR   [red] build never compiled", "  ⚠ slow disk", "▸ DONE    GREEN · Savant $0.50 · workers $0.00"]);
  });

  test("the same event twice prints once", () => {
    const { run, emit } = fakeRun();
    const out: string[] = [];
    const r = attachRenderer(run, { color: false, out: (l) => out.push(l) });
    const e = events()[0]!;
    emit(e);
    r.feed(e);
    expect(out.length).toBe(1);
  });
});
