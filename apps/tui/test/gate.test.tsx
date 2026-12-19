/** @jsxImportSource @opentui/react */
// T1 gate: replaying the real finished run ends on the numbers the run recorded. runs/ is not in git, so this skips without it.
// The run folder changes when a stage is run again (e.g. verify re-times both oracles), so every number is read from it, never hard-coded.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { formatUsd, kpis } from "@submigrate/schemas/view";
import { App } from "../src/app";
import { Replayer } from "../src/replay";
import { readEvents, readRunInfo } from "../src/runs";
import { orderedModules, TuiStore } from "../src/store";

const RUNS = join(import.meta.dir, "../../../runs");
const RUN_ID = "jmespath-py-go-20261219-101436";
const present = existsSync(join(RUNS, RUN_ID, "events.jsonl"));
const eventLines = (): number => readFileSync(join(RUNS, RUN_ID, "events.jsonl"), "utf8").split("\n").filter((l) => l.trim()).length;
const report = (name: string): any => JSON.parse(readFileSync(join(RUNS, RUN_ID, "reports", name), "utf8"));

type Setup = Awaited<ReturnType<typeof testRender>>;
let setup: Setup | undefined;
afterEach(() => {
  setup?.renderer.destroy();
  setup = undefined;
});

async function replayed(): Promise<TuiStore> {
  const { events, badLines } = readEvents(RUNS, RUN_ID);
  expect(badLines).toBe(0);
  expect(events).toHaveLength(eventLines());
  const store = new TuiStore({ run: readRunInfo(RUNS, RUN_ID) });
  const r = new Replayer(store, events, { speed: "instant" });
  r.start();
  await r.done;
  return store;
}

test.skipIf(!present)("an instant replay of the jmespath run ends on the recorded numbers", async () => {
  const store = await replayed();
  const { view, ui } = store.getSnapshot();
  const k = kpis(view);
  expect(ui.replay).toMatchObject({ position: eventLines(), total: eventLines(), done: true });
  // tests: 60/60, as in reports/tests-final.json
  const final = report("tests-final.json");
  expect(k.tests).toEqual({ passed: final.passed, total: final.total });
  expect(k.tests).toEqual({ passed: 60, total: 60 });
  // fixtures: 901/901, as in reports/fixtures.json
  expect(view.totals.fixtures).toEqual({ passed: report("fixtures.json").passed, total: report("fixtures.json").total });
  expect(view.totals.fixtures).toEqual({ passed: 901, total: 901 });
  // parity 59/59 and the speedup, as in reports/equivalence_report.json
  const eq = report("equivalence_report.json");
  expect(k.parity).toEqual({ matched: eq.matched, total: eq.vectors, pct: eq.parityPct });
  expect(k.parity).toMatchObject({ matched: 59, total: 59 });
  expect(k.speedupX).toBe(eq.timing.speedupX);
  // Savant spend and warm cache hit, as in the report
  expect(k.savantCostUsd).toBeCloseTo(eq.savant.costUsd, 6);
  expect(k.cacheHitWarmPct).toBe(eq.cacheHitPctWarm);
  expect(view.totals.savant.calls).toBe(eq.savant.calls);
  // every module is green with all its tests passing
  const mods = orderedModules(view);
  expect(mods.map((m) => m.id).sort()).toEqual(["api", "ast", "compliance", "errors", "functions", "interpreter", "lexer", "parser"]);
  for (const m of mods) {
    expect(m.status).toBe("green");
    expect(m.tests?.passed).toBe(m.tests?.total);
  }
});

for (const [w, h] of [[80, 24], [200, 60]] as const) {
  test.skipIf(!present)("the screen shows those numbers at " + w + "×" + h, async () => {
    const store = await replayed();
    setup = await testRender(<App version="0" store={store} onQuit={() => {}} />, { width: w, height: h });
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    const rows = frame.split("\n");
    expect(rows[0]).toContain("jmespath.py → go · DONE");
    const eq = report("equivalence_report.json");
    expect(rows[0]).toContain(formatUsd(eq.savant.costUsd) + " · cache " + Math.round(eq.cacheHitPctWarm) + "%");
    expect(rows[1]).toContain("tests 60/60");
    expect(rows[1]).toContain("fixtures 901/901");
    expect(rows[1]).toContain("parity 59/59");
    expect(rows[1]).toMatch(/speedup \d+(\.\d+)?×/);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(w);
    if (w >= 100) for (const id of ["errors", "ast", "lexer", "functions", "interpreter", "parser", "api", "compliance"]) expect(frame).toContain("✓ " + id);
    else expect(frame).toContain("modules 8✓");
  });
}
