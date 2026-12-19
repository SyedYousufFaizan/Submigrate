// Cancelling inside verify and the fixture rounds: a fix that has not been checked yet is put back before the stage stops.
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import type { SavantPurpose } from "@submigrate/schemas";
import { FIXTURE_REPORT } from "../../src/llm/prompts-lower";
import { polishFixtures, type CheckOutcome, type FixtureDeps } from "../../src/pipeline/fixtures";
import type { SavantSession } from "../../src/pipeline/savant-session";
import { verify } from "../../src/pipeline/verify";
import { openRun, type Run } from "../../src/run";
import { RunCancelledError } from "../../src/util/cancel";
import { fileBlock, GOOD, oracleProgram, redToyRun, SRC_ORACLE_FILE, toyIr } from "./toy-run";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

const BUGGY_GAMMA = "module.exports = { gamma: (s) => s[0].toUpperCase() };\n"; // passes its unit test, fails the vectors

function session(answers: Partial<Record<SavantPurpose, string>>): { session: SavantSession; purposes: string[] } {
  const purposes: string[] = [];
  return {
    purposes,
    session: {
      prefix: { text: "prefix", estTokens: 10, cacheKey: "k" },
      async call(purpose) {
        purposes.push(purpose);
        const text = answers[purpose] ?? "no answer";
        return {
          text,
          warm: false,
          rawUsage: null,
          record: { n: purposes.length, purpose, cacheKey: "k", effort: "low" as const, maxTokens: 1, taskText: "", responseText: text, usage: null, costUsd: 0, ttftMs: null, durationMs: 1, startedAt: new Date().toISOString(), requestBytes: 1 },
        };
      },
    },
  };
}

/** A toy run after lower: alpha and beta right, gamma buggy. */
async function lowerDoneRun(): Promise<Run> {
  const run = await redToyRun(bases);
  for (const id of ["alpha", "beta"]) fs.writeFileSync(run.path("workspace", "src", id + ".js"), GOOD[id]!);
  fs.writeFileSync(run.path("workspace", "src", "gamma.js"), BUGGY_GAMMA);
  await run.setStage("lower", "done");
  return run;
}

test("verify: cancelled while a mismatch fix is being checked → the fix is put back, the stage is failed and resumable", async () => {
  const run = await lowerDoneRun();
  const ac = new AbortController();
  const fx = session({
    oracles: fileBlock("oracle/" + SRC_ORACLE_FILE, oracleProgram("source")) + fileBlock("oracle.js", oracleProgram("target")),
    "mismatch-fix": fileBlock("src/gamma.js", GOOD.gamma!),
  });
  const unsubscribe = run.events.subscribe((e) => {
    if (e.type === "files_written" && e.payload.paths.join() === "src/gamma.js") ac.abort(); // Savant's fix is on disk, not checked yet
  });
  await expect(verify(run, { session: fx.session, iterations: 2, signal: ac.signal })).rejects.toBeInstanceOf(RunCancelledError);
  unsubscribe();
  expect(fx.purposes).toEqual(["oracles", "mismatch-fix"]);
  expect(fs.readFileSync(run.path("workspace", "src", "gamma.js"), "utf8")).toBe(BUGGY_GAMMA);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.verify).toMatchObject({ status: "failed", error: "RunCancelledError: run cancelled" });
  const evs = await again.events.readAll();
  expect(evs.filter((e) => e.type === "equivalence_result").map((e) => (e.type === "equivalence_result" ? e.payload.round : -1))).toEqual([0]);
  expect(evs.some((e) => e.type === "escalation")).toBe(false);
  expect(fs.existsSync(run.path("reports", "equivalence_report.json"))).toBe(false);

  // resume: verify again (oracles reused), the same fix is checked this time and kept
  const res = await verify(again, { session: fx.session, iterations: 2 });
  expect(res.status).toBe("green");
  expect(fs.readFileSync(run.path("workspace", "src", "gamma.js"), "utf8")).toBe(GOOD.gamma!);
}, 30_000);

test("verify: a signal aborted between rounds stops before the next Savant call", async () => {
  const run = await lowerDoneRun();
  const ac = new AbortController();
  const fx = session({ oracles: fileBlock("oracle/" + SRC_ORACLE_FILE, oracleProgram("source")) + fileBlock("oracle.js", oracleProgram("target")) });
  const unsubscribe = run.events.subscribe((e) => {
    if (e.type === "equivalence_result") ac.abort();
  });
  await expect(verify(run, { session: fx.session, iterations: 2, signal: ac.signal })).rejects.toBeInstanceOf(RunCancelledError);
  unsubscribe();
  expect(fx.purposes).toEqual(["oracles"]); // no mismatch-fix call
}, 30_000);

test("fixtures: cancelled while Savant's fixture fix is being checked → the module file is put back", async () => {
  const run = await redToyRun(bases);
  for (const id of ["alpha", "beta", "gamma"]) fs.writeFileSync(run.path("workspace", "src", id + ".js"), GOOD[id]!);
  const ac = new AbortController();
  const report = (ok: boolean): void => {
    fs.mkdirSync(run.path("workspace", ".submigrate"), { recursive: true });
    fs.writeFileSync(run.path("workspace", FIXTURE_REPORT), JSON.stringify({ cases: [{ file: "cases.json", case: "c1", ok, expected: "1", got: ok ? "1" : "2" }] }));
  };
  let checks = 0;
  const outcome: CheckOutcome = {
    ok: true,
    summary: { total: 0, passed: 0, failed: 0, byModule: {} },
    test: { total: 0, passed: 0, failed: 0, skipped: 0, buildFailed: false, tests: [], exitCode: 0, durationMs: 1, output: "" },
  };
  const fx = session({ "fixture-fix": fileBlock("src/alpha.js", "module.exports = { alpha: (x) => x * 3 };\n") });
  const deps: FixtureDeps = {
    run,
    ir: toyIr(),
    getSession: async () => fx.session,
    check: async () => {
      checks++;
      if (checks === 1) {
        report(false);
        return outcome;
      }
      ac.abort(); // the check of Savant's fix is killed half-way
      throw new RunCancelledError();
    },
    say: () => undefined,
    guardBudget: () => undefined,
    signal: ac.signal,
  };
  await expect(polishFixtures(deps, { status: "ready", files: ["cases.json"], testPath: "fixtures_test.js", createdAt: "" })).rejects.toBeInstanceOf(RunCancelledError);
  expect(fx.purposes).toEqual(["fixture-fix"]);
  expect(fs.readFileSync(run.path("workspace", "src", "alpha.js"), "utf8")).toBe(GOOD.alpha!);
  expect(fs.existsSync(run.path("workspace", FIXTURE_REPORT))).toBe(false);
});
