import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RunEvent } from "../src/index";
import { formatTokens, formatUsd, initialView, kpis, reduce, reduceAll, terminalLine } from "../src/view";

const FIXTURE = join(import.meta.dir, "../../../fixtures/demo-run");
const events: RunEvent[] = readFileSync(join(FIXTURE, "events.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => RunEvent.parse(JSON.parse(l)));

const ofType = <T extends RunEvent["type"]>(t: T) => events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === t);

describe("view reducer over fixtures/demo-run", () => {
  const s = reduceAll(events);
  const k = kpis(s);

  test("final KPIs", () => {
    expect(s.finished).toBe("green");
    expect(s.fixture).toBe(true);
    expect(s.runId).toBe("demo-run");
    expect(k.tests).toEqual({ passed: 40, total: 40 });
    expect(k.parity).toEqual({ matched: 36, total: 36, pct: 100 });
    expect(k.speedupX).not.toBeNull();
    expect(k.speedupX!).toBeCloseTo(26.2, 1);
    expect(k.contextTokens).toEqual({ value: 2_287_114, estimated: false });
    expect(k.cacheHitWarmPct!).toBeGreaterThan(95);
    expect(k.cacheHitWarmPct!).toBeLessThan(98);
    expect(k.savantCostUsd).toBeGreaterThan(0.3);
    expect(k.workerCostUsd).toBeCloseTo(1.84, 2);
  });

  test("stages, modules, oracle feed", () => {
    for (const st of Object.values(s.stages)) expect(st.status).toBe("done");
    expect(Object.keys(s.modules).sort()).toEqual(["functions", "interpreter", "lexer", "parser", "types"]);
    for (const m of Object.values(s.modules)) {
      expect(m.status).toBe("green");
      expect(m.tests?.passed).toBe(m.tests?.total);
    }
    expect(s.modules.interpreter!.wave).toBe(2);
    expect(s.waveCount).toBe(3);
    expect(s.redBaseline).toEqual({ passed: 0, failed: 40, total: 40 });
    expect(s.tests?.phase).toBe("final");
    expect(s.oracle.length).toBeGreaterThanOrEqual(4);
    for (const o of s.oracle) {
      expect(o.answer).toBeTruthy();
      expect(o.answeredAt).toBeTruthy();
    }
    expect(s.oracle.some((o) => o.asker === "user")).toBe(true);
    expect(s.escalations).toHaveLength(1);
    expect(s.savantCalls.length).toBe(s.totals.savant.calls);
    expect(s.context?.realPromptTokens).toBe(2_287_114);
    expect(s.toolchain?.preset).toBe("go");
    expect(s.vectors).toBe(36);
    expect(s.lastSeq).toBe(events.length);
  });

  test("before any Savant call, context is the packer estimate", () => {
    const idx = events.findIndex((e) => e.type === "savant_call");
    const early = reduceAll(events.slice(0, idx));
    const ek = kpis(early);
    expect(ek.contextTokens?.estimated).toBe(true);
    expect(ek.contextTokens?.value).toBe(ofType("context_packed")[0]!.payload.estTokens);
    expect(ek.cacheHitWarmPct).toBeNull();
    expect(ek.tests).toBeNull();
    expect(ek.parity).toBeNull();
    expect(ek.speedupX).toBeNull();
  });

  test("tests climb red → green", () => {
    const seen: string[] = [];
    let st = initialView();
    for (const e of events) {
      const before = st.tests;
      st = reduce(st, e);
      if (st.tests && st.tests !== before) seen.push(st.tests.passed + "/" + st.tests.total);
    }
    expect(seen).toEqual(["0/40", "14/40", "31/40", "40/40", "40/40"]);
  });

  test("reduce ignores duplicate / old seq and does not mutate", () => {
    const half = reduceAll(events.slice(0, 50));
    const snapshot = JSON.stringify(half);
    const again = reduce(half, events[49]!);
    expect(again).toBe(half);
    const older = reduce(half, events[10]!);
    expect(older).toBe(half);
    const next = reduce(half, events[50]!);
    expect(next).not.toBe(half);
    expect(JSON.stringify(half)).toBe(snapshot);
    // replaying the full stream twice gives the same state
    let twice = reduceAll(events);
    for (const e of events) twice = reduce(twice, e);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(s));
  });

  test("terminal is capped at 400 lines", () => {
    let st = initialView();
    for (let i = 1; i <= 450; i++) {
      st = reduce(st, { v: 1, seq: i, ts: "2026-12-19T09:00:00.000Z", runId: "r", type: "log", payload: { level: "info", message: "line " + i } });
    }
    expect(st.terminal).toHaveLength(400);
    expect(st.terminal[0]!.text).toContain("line 51");
    expect(st.terminal[399]!.text).toContain("line 450");
  });
});

describe("terminalLine (SPEC §15 format)", () => {
  const first = <T extends RunEvent["type"]>(t: T) => ofType(t)[0]!;

  test("key events produce the documented one-liners", () => {
    expect(terminalLine(first("context_packed"))).toMatch(/^▸ PACK {4}2\.31M tok est · \d+ files · key submigrate-/);
    expect(terminalLine(first("savant_call"))).toMatch(/^▸ LIFT {4}Savant \(cold\) 2,287,114 tok · 0% cached · \$0\.25 · 92 s$/);
    expect(terminalLine(first("ir_lifted"))).toContain("5 modules · 3 waves · 36 vectors");
    expect(terminalLine(first("red_baseline"))).toBe("▸ RED     build ok · 0/40 tests passing");
    expect(terminalLine(first("wave_started"))).toBe("▸ WAVE 0  types, lexer");
    expect(terminalLine(first("oracle_query"))).toBe('  ⇢ lexer asks Savant: "Does any caller rely on Token.end being exclusive?"');
    expect(terminalLine(first("oracle_answer"))).toMatch(/^ {2}⇠ Savant 96\.\d% cached · \$0\.03 · 9\.2 s: "Yes — /);
    expect(terminalLine(ofType("test_progress").at(-1)!)).toBe("▸ TESTS   40/40 GREEN (final)");
    expect(terminalLine(first("equivalence_result"))).toBe("▸ VERIFY  36/36 parity · source 812 ms vs target 31 ms (in-process) · 26.2× faster");
    expect(terminalLine(first("run_finished"))).toMatch(/^▸ DONE {4}GREEN · Savant \$0\.54 · warm cache hit 96\.\d% · workers \$1\.84$/);
    expect(terminalLine(first("error"))).toMatch(/^✗ ERROR {3}\[lower\] wave 1 build failed/);
    expect(terminalLine(first("escalation"))).toContain("Savant fixed functions");
  });

  test("with state, VERIFY names the target language", () => {
    const eq = first("equivalence_result");
    const before = reduceAll(events.filter((e) => e.seq < eq.seq));
    expect(terminalLine(eq, before)).toContain("vs go 31 ms");
  });

  test("quiet events return null", () => {
    expect(terminalLine(first("totals"))).toBeNull();
    expect(terminalLine(first("stage_started"))).toBeNull();
    expect(terminalLine(ofType("module_status").find((e) => e.payload.status === "coding" && e.payload.attempt === 1)!)).toBeNull();
  });

  test("every event type is handled", () => {
    for (const e of events) {
      const out = terminalLine(e);
      expect(out === null || typeof out === "string").toBe(true);
    }
  });
});

describe("formatters", () => {
  test("formatTokens", () => {
    expect(formatTokens(2_312_480)).toBe("2.31M");
    expect(formatTokens(48_210)).toBe("48.2K");
    expect(formatTokens(812)).toBe("812");
    expect(formatTokens(999_990)).toBe("1.00M");
  });
  test("formatUsd", () => {
    expect(formatUsd(0.6123)).toBe("$0.61");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(1.8424)).toBe("$1.84");
  });
});
