import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import type { RunEvent } from "@submigrate/schemas";
import { planStages, runStages } from "../../src/pipeline/orchestrate";
import * as core from "../../src/index";
import { RunCancelledError } from "../../src/util/cancel";
import { openRun, type Run } from "../../src/run";
import { fakeSubqFetch, GOOD, hangUntilAborted, packedToyRun, redToyRun, STUB } from "./toy-run";

const bases: string[] = [];
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

const events = async (run: Run): Promise<RunEvent[]> => run.events.readAll();
const logsOf = (evs: RunEvent[]): string[] => evs.flatMap((e) => (e.type === "log" ? [e.payload.level + " " + e.payload.message] : []));
const ws = (run: Run, rel: string): string => fs.readFileSync(run.path("workspace", rel), "utf8");

test("core exports the orchestration (also through the package index)", () => {
  expect(core.runStages).toBe(runStages);
  expect(core.planStages).toBe(planStages);
  expect(planStages({ stages: { pack: { status: "done" }, lift: { status: "done" }, red: { status: "pending" }, lower: { status: "pending" }, verify: { status: "pending" } } })).toEqual(["red", "lower", "verify"]);
});

test("a full run from red to verify through runStages, with no log callback and no hook (nothing reaches stdout)", async () => {
  const run = await redToyRun(bases);
  const f = fakeSubqFetch();
  const res = await runStages(run, { fetch: f.fetch, concurrency: 1, finish: true });
  expect(res).toEqual({ status: "green", ran: ["lower", "verify"] });
  expect(f.tasks).toEqual(["IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta", "IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES", "ORACLES"]);
  const evs = await events(run);
  expect(evs.at(-1)).toMatchObject({ type: "run_finished", payload: { status: "green" } });
});

// ── review pause ──
test("onReview is called with the IR path after lift, awaited, and the run stops for review; resume re-checks the edited IR and goes on", async () => {
  const run = await packedToyRun(bases);
  const f = fakeSubqFetch();
  const irPath = run.path("ir", "feature_ir.json");
  const order: string[] = [];
  const seen: string[] = [];
  const res = await runStages(run, {
    to: "lift",
    review: true,
    fetch: f.fetch,
    log: (l) => order.push(l),
    onReview: async (p) => {
      seen.push(p);
      await new Promise((r) => setTimeout(r, 20));
      // the human edits the IR while the run waits
      const ir = JSON.parse(fs.readFileSync(p, "utf8")) as { modules: { id: string; title: string }[] };
      ir.modules[0]!.title = "Doubling, edited during review";
      fs.writeFileSync(p, JSON.stringify(ir));
      order.push("(review closed)");
    },
  });
  expect(res).toEqual({ status: "partial", ran: ["lift"] });
  expect(seen).toEqual([irPath]);
  expect(order).toEqual(["IR written for review: " + irPath, "(review closed)", "edit it, then: submigrate resume " + run.id]);
  expect(run.state.awaitingReview).toBe(true);
  expect((await events(run)).some((e) => e.type === "run_finished")).toBe(false);

  const again = await openRun(run.cfg, run.id);
  again.cfg.worker = run.cfg.worker;
  const logs2: string[] = [];
  let calledAgain = false;
  const res2 = await runStages(again, { to: "red", fetch: f.fetch, log: (l) => logs2.push(l), onReview: async () => void (calledAgain = true) });
  expect(res2).toEqual({ status: "green", ran: ["red"] });
  expect(logs2).toEqual(["IR re-checked ok"]);
  expect(calledAgain).toBe(false);
  expect(again.state.awaitingReview).toBeUndefined();
  const lifted = (await events(again)).filter((e) => e.type === "ir_lifted");
  expect(lifted.at(-1)).toMatchObject({ payload: { modules: [{ id: "alpha", title: "Doubling, edited during review" }, { id: "beta" }, { id: "gamma" }] } });
  expect(f.tasks).toEqual(["LIFT", "RED BASELINE"]);
}, 30_000);

test("with yes, or without a hook, the review pause only logs (non-interactive)", async () => {
  for (const variant of ["yes", "no hook"] as const) {
    const run = await packedToyRun(bases);
    const f = fakeSubqFetch();
    const order: string[] = [];
    let called = false;
    const res = await runStages(run, {
      to: "lift",
      review: true,
      fetch: f.fetch,
      log: (l) => order.push(l),
      ...(variant === "yes" ? { yes: true, onReview: async () => void (called = true) } : {}),
    });
    expect(res).toEqual({ status: "partial", ran: ["lift"] });
    expect(called).toBe(false);
    expect(order).toEqual(["IR written for review: " + run.path("ir", "feature_ir.json"), "edit it, then: submigrate resume " + run.id]);
  }
}, 30_000);

// ── cancellation ──
test("abort between stages: the next stage does not start, stays pending, and resume runs it", async () => {
  const run = await redToyRun(bases);
  const f = fakeSubqFetch();
  const ac = new AbortController();
  const res = await runStages(run, {
    fetch: f.fetch,
    concurrency: 1,
    finish: true,
    signal: ac.signal,
    log: (l) => {
      if (l.startsWith("lower finished")) ac.abort();
    },
  });
  expect(res).toMatchObject({ status: "failed", cancelled: true, failedStage: "verify", ran: ["lower"] });
  expect(res.error).toBeInstanceOf(RunCancelledError);
  expect(run.state.stages.lower.status).toBe("done");
  expect(run.state.stages.verify.status).toBe("pending");
  const evs = await events(run);
  expect(evs.some((e) => e.type === "stage_started" && e.payload.stage === "verify")).toBe(false);
  expect(logsOf(evs)).toContain("warn run cancelled before verify; resume continues from verify");
  expect(evs.at(-1)).toMatchObject({ type: "run_finished", payload: { status: "failed" } });
  expect(f.tasks).not.toContain("ORACLES");

  const res2 = await runStages(await openRun(run.cfg, run.id), { fetch: f.fetch, concurrency: 1 });
  expect(res2).toEqual({ status: "green", ran: ["verify"] });
  expect(f.tasks.at(-1)).toBe("ORACLES");
}, 30_000);

test("abort between lower waves: wave 2 never starts, lower is left failed ('run cancelled'), and resume finishes it", async () => {
  const run = await redToyRun(bases);
  const f = fakeSubqFetch();
  const ac = new AbortController();
  const unsubscribe = run.events.subscribe((e) => {
    if (e.type === "module_status" && e.payload.moduleId === "beta" && e.payload.status === "green") ac.abort(); // wave 1's checkpoint
  });
  const res = await runStages(run, { fetch: f.fetch, concurrency: 1, signal: ac.signal });
  unsubscribe();
  expect(res).toMatchObject({ status: "failed", cancelled: true, failedStage: "lower", ran: [] });
  expect(res.error).toBeInstanceOf(RunCancelledError);

  const after = await openRun(run.cfg, run.id);
  expect(after.state.stages.lower.status).toBe("failed");
  expect(after.state.stages.lower.error).toBe("RunCancelledError: run cancelled");
  expect(after.state.stages.verify.status).toBe("pending");
  expect(after.state.modules.alpha!.status).toBe("green");
  expect(after.state.modules.beta!.status).toBe("green");
  expect(after.state.modules.gamma!.status).toBe("pending");
  expect(ws(after, "src/gamma.js")).toBe(STUB);
  expect(f.tasks).toEqual(["IMPLEMENT ONE MODULE alpha", "IMPLEMENT ONE MODULE beta"]);
  const evs = await events(after);
  expect(evs.filter((e) => e.type === "wave_started").length).toBe(1);
  expect(evs.some((e) => e.type === "error" && e.payload.stage === "lower" && e.payload.message === "RunCancelledError: run cancelled")).toBe(true);
  expect(evs.some((e) => e.type === "stage_finished" && e.payload.stage === "lower" && e.payload.status === "failed")).toBe(true);
  expect(logsOf(evs)).toContain("warn run cancelled during lower; resume continues from lower");
  expect(planStages(after.state)).toEqual(["lower", "verify"]);

  after.cfg.worker = run.cfg.worker;
  const res2 = await runStages(after, { fetch: f.fetch, concurrency: 1 });
  expect(res2).toEqual({ status: "green", ran: ["lower", "verify"] });
  expect(f.tasks.slice(2)).toEqual(["IMPLEMENT ONE MODULE gamma", "ORIGINAL TEST FIXTURES", "ORACLES"]);
  expect(ws(after, "src/gamma.js")).toBe(GOOD.gamma!);
  expect(logsOf(await events(after))).toContain("info wave 1: every module is already green, skipping");
}, 30_000);

test("abort during an in-flight Savant call: the request is aborted, no module file is touched, the call record says so, and resume works", async () => {
  const run = await redToyRun(bases);
  const ac = new AbortController();
  let fetchSawAbort = false;
  const f = fakeSubqFetch(async (r) => {
    if (r.kind !== "IMPLEMENT ONE MODULE" || r.module !== "alpha" || ac.signal.aborted) return undefined;
    r.signal?.addEventListener("abort", () => void (fetchSawAbort = true), { once: true });
    setTimeout(() => ac.abort(), 30);
    return hangUntilAborted(r.signal);
  });
  const t0 = Date.now();
  const res = await runStages(run, { fetch: f.fetch, concurrency: 1, signal: ac.signal });
  expect(Date.now() - t0).toBeLessThan(10_000);
  expect(res).toMatchObject({ status: "failed", cancelled: true, failedStage: "lower" });
  expect(fetchSawAbort).toBe(true);
  expect(ws(run, "src/alpha.js")).toBe(STUB);
  expect(f.tasks).toEqual(["IMPLEMENT ONE MODULE alpha"]);

  const calls = fs.readdirSync(run.path("calls")).sort();
  expect(calls).toEqual(["001-worker.json"]);
  const rec = JSON.parse(fs.readFileSync(run.path("calls", calls[0]!), "utf8")) as { error?: string; costUsd: number };
  expect(rec).toMatchObject({ error: "run cancelled", costUsd: 0 });

  const evs = await events(run);
  expect(evs.some((e) => e.type === "files_written")).toBe(false);
  expect(evs.some((e) => e.type === "savant_call")).toBe(false);
  expect(logsOf(evs).some((l) => l.includes("savant worker attempt"))).toBe(false); // not reported as a failed attempt
  expect(run.state.stages.lower.status).toBe("failed");

  const again = await openRun(run.cfg, run.id);
  again.cfg.worker = run.cfg.worker;
  const res2 = await runStages(again, { fetch: f.fetch, concurrency: 1 });
  expect(res2).toEqual({ status: "green", ran: ["lower", "verify"] });
  expect(fs.readdirSync(run.path("calls")).sort().slice(0, 2)).toEqual(["001-worker.json", "002-worker.json"]); // numbering continues after the cancelled call
}, 30_000);

test("a signal that is already aborted runs nothing", async () => {
  const run = await redToyRun(bases);
  const f = fakeSubqFetch();
  const ac = new AbortController();
  ac.abort();
  const res = await runStages(run, { fetch: f.fetch, signal: ac.signal });
  expect(res).toMatchObject({ status: "failed", cancelled: true, failedStage: "lower", ran: [] });
  expect(f.tasks).toEqual([]);
  expect(run.state.stages.lower.status).toBe("pending");
});
