import { test, expect, describe } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
  EquivalenceReport,
  FeatureIR,
  PackManifest,
  RunEvent,
  RunState,
  TestSummary,
  Vector,
} from "../src/index";

const FIXTURE = join(import.meta.dir, "../../../fixtures/demo-run");
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(FIXTURE, rel), "utf8"));

function expectValid<S extends z.ZodType>(schema: S, value: unknown, label: string): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error(label + " is invalid:\n" + JSON.stringify(r.error.issues.slice(0, 5), null, 2));
  return r.data;
}

describe("fixtures/demo-run is a valid, clearly-marked fixture", () => {
  const run = expectValid(RunState, readJson("run.json"), "run.json");
  const ir = expectValid(FeatureIR, readJson("ir/feature_ir.json"), "ir/feature_ir.json");
  const rawVectors = readJson("ir/vectors.json");
  const manifest = expectValid(PackManifest, readJson("pack/manifest.json"), "pack/manifest.json");
  const red = expectValid(TestSummary, readJson("reports/red.json"), "reports/red.json");
  const final = expectValid(TestSummary, readJson("reports/tests-final.json"), "reports/tests-final.json");
  const eq = expectValid(EquivalenceReport, readJson("reports/equivalence_report.json"), "reports/equivalence_report.json");
  const lines = readFileSync(join(FIXTURE, "events.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "");
  const events = lines.map((l, i) => expectValid(RunEvent, JSON.parse(l), "events.jsonl line " + (i + 1)));

  test("run.json is marked as a fixture", () => {
    expect(run.runId).toBe("demo-run");
    expect(run.fixture).toBe(true);
    expect(run.input.value).toBe("fixture://jmespath-demo");
    for (const st of Object.values(run.stages)) expect(st.status).toBe("done");
    expect(Object.keys(run.modules)).toHaveLength(5);
    for (const m of Object.values(run.modules)) expect(m.status).toBe("green");
  });

  test("no prefix.txt is shipped", () => {
    expect(existsSync(join(FIXTURE, "pack/prefix.txt"))).toBe(false);
  });

  test("vectors.json: 36 valid vectors, every op is a contract operation", () => {
    expect(Array.isArray(rawVectors)).toBe(true);
    const vectors = (rawVectors as unknown[]).map((v, i) => expectValid(Vector, v, "vector " + i));
    expect(vectors).toHaveLength(36);
    expect(new Set(vectors.map((v) => v.id)).size).toBe(36);
    const ops = new Set(ir.equivalenceContract.operations.map((o) => o.name));
    for (const v of vectors) expect(ops.has(v.op)).toBe(true);
  });

  test("feature IR uses the Go preset and consistent waves", () => {
    expect(ir.targetToolchain.preset).toBe("go");
    expect(ir.targetToolchain.buildCmd).toBe("go test -count=1 -run ^$ ./...");
    expect(ir.targetToolchain.testCmd).toBe("go test -count=1 -json ./...");
    expect(ir.targetToolchain.testParser).toBe("go-json");
    const ids = ir.modules.map((m) => m.id);
    expect(ir.waves?.flat().sort()).toEqual([...ids].sort());
    for (const m of ir.modules) for (const d of m.dependsOn) expect(ids).toContain(d);
    for (const [id, m] of Object.entries(run.modules)) expect(ir.waves?.[m.wave]).toContain(id);
  });

  test("events: seq strictly increasing from 1, one runId, ts ordered", () => {
    expect(events.length).toBeGreaterThanOrEqual(60);
    events.forEach((e, i) => expect(e.seq).toBe(i + 1));
    for (const e of events) expect(e.runId).toBe("demo-run");
    for (let i = 1; i < events.length; i++) expect(Date.parse(events[i]!.ts)).toBeGreaterThanOrEqual(Date.parse(events[i - 1]!.ts));
    const first = events[0]!;
    expect(first.type).toBe("log");
    if (first.type === "log") expect(first.payload.message.startsWith("FIXTURE DATA — not a real run")).toBe(true);
  });

  test("events use every event type", () => {
    const types = new Set(events.map((e) => e.type));
    for (const t of RunEvent.options.map((o) => o.shape.type.value)) expect(types).toContain(t);
  });

  test("totals agree across run.json, events and reports", () => {
    const last = events.at(-1)!;
    expect(last.type).toBe("run_finished");
    if (last.type !== "run_finished") return;
    expect(last.payload.status).toBe("green");
    expect(last.payload.totals).toEqual(run.totals);
    const totalsEvents = events.filter((e) => e.type === "totals");
    expect(totalsEvents.at(-1)!.payload).toEqual(run.totals);
    const calls = events.filter((e) => e.type === "savant_call");
    expect(calls).toHaveLength(run.totals.savant.calls);
    const sum = (f: (p: (typeof calls)[number]["payload"]) => number) => calls.reduce((a, e) => a + f(e.payload), 0);
    expect(sum((p) => p.promptTokens)).toBe(run.totals.savant.promptTokens);
    expect(sum((p) => p.cachedTokens)).toBe(run.totals.savant.cachedTokens);
    expect(sum((p) => p.costUsd)).toBeCloseTo(run.totals.savant.costUsd, 5);
    expect(eq.savant).toEqual(run.totals.savant);
    expect(run.totals.tests).toEqual({ passed: final.passed, failed: final.failed, total: final.total });
    expect(run.totals.parity).toEqual({ matched: eq.matched, total: eq.vectors });
    expect(run.totals.speedupX).toBe(eq.timing.speedupX);
    expect(red.passed).toBe(0);
    expect(red.total).toBe(final.total);
    expect(eq.vectors).toBe((rawVectors as unknown[]).length);
  });

  test("manifest numbers are self-consistent", () => {
    expect(manifest.cacheKey).toBe(run.cacheKey!);
    expect(manifest.sections.reduce((a, s) => a + s.files, 0)).toBe(manifest.files.length);
    const packed = events.find((e) => e.type === "context_packed");
    expect(packed?.type === "context_packed" && packed.payload.estTokens).toBe(manifest.estTokens);
  });

  test("workspace and source sample files exist", () => {
    for (const f of ["workspace/go.mod", "workspace/types.go", "workspace/lexer.go", "workspace/parser.go", "source/lexer.py", "source/parser.py"]) {
      expect(existsSync(join(FIXTURE, f))).toBe(true);
    }
  });
});
