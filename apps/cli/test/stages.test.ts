import { describe, expect, test } from "bun:test";
import type { RunState, StageName, StageStatus } from "@submigrate/schemas";
import { planStages } from "../src/stages";

function state(s: Partial<Record<StageName, StageStatus>>): Pick<RunState, "stages"> {
  const get = (n: StageName): { status: StageStatus } => ({ status: s[n] ?? "pending" });
  return { stages: { pack: get("pack"), lift: get("lift"), red: get("red"), lower: get("lower"), verify: get("verify") } };
}

describe("planStages", () => {
  test("a fresh run plans pack, lift, red", () => {
    expect(planStages(state({}))).toEqual(["pack", "lift", "red", "lower", "verify"]);
  });

  test("done stages are skipped", () => {
    expect(planStages(state({ pack: "done" }))).toEqual(["lift", "red", "lower", "verify"]);
    expect(planStages(state({ pack: "done", lift: "done", red: "done" }))).toEqual(["lower", "verify"]);
    expect(planStages(state({ pack: "done", lift: "done", red: "done", lower: "done", verify: "done" }))).toEqual([]);
  });

  test("a failed or interrupted stage runs again", () => {
    expect(planStages(state({ pack: "done", lift: "failed" }))).toEqual(["lift", "red", "lower", "verify"]);
    expect(planStages(state({ pack: "done", lift: "running" }))).toEqual(["lift", "red", "lower", "verify"]);
  });

  test("once a stage has to run, later done stages run again too", () => {
    expect(planStages(state({ pack: "done", lift: "failed", red: "done" }))).toEqual(["lift", "red", "lower", "verify"]);
  });

  test("force redoes the stage and every later one in range", () => {
    const all = state({ pack: "done", lift: "done", red: "done" });
    expect(planStages(all, { from: "lift", force: true })).toEqual(["lift", "red", "lower", "verify"]);
    expect(planStages(all, { from: "lift", to: "lift", force: true })).toEqual(["lift"]);
    expect(planStages(all, { from: "red", to: "red" })).toEqual([]);
  });

  test("the to-limit is honoured, and the range ends at verify", () => {
    expect(planStages(state({}), { to: "lift" })).toEqual(["pack", "lift"]);
    expect(planStages(state({}), { to: "verify" })).toEqual(["pack", "lift", "red", "lower", "verify"]);
    expect(planStages(state({}), { from: "lower" })).toEqual(["lower", "verify"]);
    expect(planStages(state({}), { from: "verify" })).toEqual(["verify"]);
  });
});
