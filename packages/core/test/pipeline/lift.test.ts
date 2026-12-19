import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import { openRun } from "../../src/run";
import { checkLiftAnswer, lift, LiftError, revalidateIR } from "../../src/pipeline/lift";
import { asJsonAnswer, fakeSubq, module_, packedRun, sampleLiftObject, tmp, type Captured } from "./m2-helpers";

const bases: string[] = [];
async function setup() {
  const base = await tmp("sm-lift-");
  bases.push(base);
  return { base, run: await packedRun(base, "go") };
}
afterAll(async () => {
  for (const b of bases) await fs.promises.rm(b, { recursive: true, force: true });
});

test("a valid answer becomes feature_ir.json + vectors.json with waves, and the call is recorded", async () => {
  const { run } = await setup();
  const seen: Captured[] = [];
  const ir = await lift(run, { fetch: fakeSubq([asJsonAnswer(sampleLiftObject())], seen), hostToolchains: [{ name: "go", version: "go1.27", path: "/x/go" }] });

  expect(seen.length).toBe(1);
  expect(ir.waves).toEqual([["lexer"], ["parser"], ["interp"]]);
  expect(ir.targetToolchain.preset).toBe("go"); // preset merge replaced what the model wrote
  expect(ir.targetToolchain.buildCmd).toBe("go test -count=1 -run ^$ ./...");
  expect(ir.targetToolchain.manifestFiles["go.mod"]).toBe("module demo\n\ngo 1.22\n");

  const saved = JSON.parse(await fs.promises.readFile(run.path("ir", "feature_ir.json"), "utf8"));
  expect(saved.waves).toEqual([["lexer"], ["parser"], ["interp"]]);
  const vectors = JSON.parse(await fs.promises.readFile(run.path("ir", "vectors.json"), "utf8")) as { args: unknown[] }[];
  expect(vectors.length).toBe(32);
  expect(vectors[0]!.args).toEqual(["foo", { foo: 0, nothing: null }]); // null data inside args survives
  expect((await fs.promises.readFile(run.path("ir", "lift_raw.md"), "utf8")).includes("Here is the plan.")).toBe(true);

  const rec = JSON.parse(await fs.promises.readFile(run.path("calls", "001-lift.json"), "utf8"));
  expect(rec.purpose).toBe("lift");
  expect(rec.usage.promptTokens).toBe(1_600_000);
  expect(rec.taskText.startsWith("TASK: LIFT")).toBe(true);
  expect(JSON.stringify(rec).includes("SUBMIGRATE ARCHIVE")).toBe(false); // never contains the prefix

  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lift.status).toBe("done");
  expect(again.state.totals.savant.calls).toBe(1);
  expect(again.state.totals.savant.promptTokens).toBe(1_600_000);
  expect(again.state.totals.savant.warmPromptTokens).toBe(0); // first call is cold
  expect(again.state.calibration).toEqual({ estTokens: 1000, realPromptTokens: 1_600_000 });
  expect(again.state.modules["parser"]).toEqual({ status: "pending", wave: 1, attempts: 0, escalations: 0 });
  const types = (await again.events.readAll()).map((e) => e.type);
  expect(types).toContain("savant_call");
  expect(types).toContain("ir_lifted");
  const body = seen[0]!.body;
  expect(body.reasoning_effort).toBe("high");
  expect(body.max_tokens).toBe(100_000);
  expect((body.messages as { content: string }[])[1]!.content.startsWith("SUBMIGRATE ARCHIVE v1")).toBe(true);
});

test("a bad first answer gets exactly one repair call (warm, with the errors and the previous answer)", async () => {
  const { run } = await setup();
  const seen: Captured[] = [];
  const bad = sampleLiftObject({ modules: [module_("lexer", ["parser"]), module_("parser", ["lexer"]), module_("interp")] }, 5);
  const ir = await lift(run, { fetch: fakeSubq([asJsonAnswer(bad), asJsonAnswer(sampleLiftObject())], seen), hostToolchains: [] });
  expect(ir.modules.length).toBe(3);
  expect(seen.length).toBe(2);
  const task = (seen[1]!.body.messages as { content: string }[])[1]!.content;
  expect(task).toContain("TASK: LIFT REPAIR");
  expect(task).toContain("dependency cycle: lexer → parser → lexer");
  expect(task).toContain("expected 30–60 vectors, got 5");
  expect(task).toContain('"id": "interp"'); // the previous answer is included
  const again = await openRun(run.cfg, run.id);
  expect(again.state.totals.savant.calls).toBe(2);
  expect(again.state.totals.savant.warmPromptTokens).toBe(1_600_000);
  expect(again.state.totals.savant.warmCachedTokens).toBe(1_584_000);
  expect(await fs.promises.readdir(run.path("calls"))).toEqual(["001-lift.json", "002-lift-repair.json"]);
});

test("still invalid after the repair: stage fails with readable errors, no third call", async () => {
  const { run } = await setup();
  const seen: Captured[] = [];
  const bad = sampleLiftObject({}, 3);
  let err: unknown;
  try {
    await lift(run, { fetch: fakeSubq([asJsonAnswer(bad)], seen), hostToolchains: [] });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(LiftError);
  expect((err as LiftError).errors.join("\n")).toContain("expected 30–60 vectors, got 3");
  expect(seen.length).toBe(2);
  const again = await openRun(run.cfg, run.id);
  expect(again.state.stages.lift.status).toBe("failed");
  expect(again.state.stages.lift.error).toContain("expected 30–60 vectors");
});

test("lift refuses to run before pack is done", async () => {
  const { run } = await setup();
  await run.setStage("pack", "pending");
  const seen: Captured[] = [];
  await expect(lift(run, { fetch: fakeSubq(["x"], seen), hostToolchains: [] })).rejects.toThrow("pack has not finished");
  expect(seen.length).toBe(0);
});

test("review mode stops with awaitingReview; revalidateIR checks the human's edits", async () => {
  const { run } = await setup();
  await lift(run, { review: true, fetch: fakeSubq([asJsonAnswer(sampleLiftObject())], []), hostToolchains: [] });
  expect(run.state.awaitingReview).toBe(true);
  expect(run.state.stages.lift.status).toBe("done");

  const file = run.path("ir", "feature_ir.json");
  const ir = JSON.parse(await fs.promises.readFile(file, "utf8"));
  const good = structuredClone(ir);
  ir.modules[0].dependsOn = ["interp"]; // creates a cycle
  await fs.promises.writeFile(file, JSON.stringify(ir));
  await expect(revalidateIR(run)).rejects.toThrow("the edited IR is not valid");
  expect(run.state.awaitingReview).toBe(true);

  good.modules[2].dependsOn = ["lexer"]; // interp now only needs lexer → waves change
  await fs.promises.writeFile(file, JSON.stringify(good));
  const fixed = await revalidateIR(run);
  expect(fixed.waves).toEqual([["lexer"], ["parser", "interp"]]);
  expect(run.state.awaitingReview).toBeUndefined();
  expect(run.state.modules["interp"]!.wave).toBe(1);
});

test("checkLiftAnswer: null fields, unknown ops, bad oracle command and Go layout are reported", () => {
  const o = sampleLiftObject({
    sourceToolchain: { language: "python", oracleFile: "o.py", oracleCmd: "perl o.pl" },
    modules: [module_("lexer"), { ...module_("parser", ["lexer"]), targetPath: "pkg/parser.go" }, module_("interp")],
    vectors: Array.from({ length: 30 }, (_, i) => ({ id: "v" + i, op: i === 0 ? "nosuchop" : "search", args: [], why: "w" })),
  });
  const r = checkLiftAnswer(asJsonAnswer(o), { targetLanguage: "go" });
  expect(r.ok).toBe(false);
  if (!r.ok) {
    const all = r.errors.join("\n");
    expect(all).toContain('vector v0 uses op "nosuchop"');
    expect(all).toContain('program "perl" is not allowed');
    expect(all).toContain("Go files must sit in the workspace root");
  }
});
