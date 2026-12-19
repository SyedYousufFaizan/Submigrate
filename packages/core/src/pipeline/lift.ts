// Stage 1: LIFT — one Savant call turns the archive into the Feature IR + test vectors (SPEC §13.1).
import fs from "node:fs";
import { z } from "zod";
import { LiftOutput, Vector, type DetectedToolchain, type FeatureIR } from "@submigrate/schemas";
import { extractJson, stripNulls, zodErrors } from "../llm/json";
import { liftRepairTask, liftTask } from "../llm/prompts";
import { redactError } from "../util/redact";
import { ALLOWED_BINARIES, splitCommand } from "../util/proc";
import { detectToolchains } from "../toolchain/detect";
import { getPreset, mergeToolchain } from "../toolchain/presets";
import type { Run } from "../run";
import { computeWaves, validateModules, waveOf } from "./dag";
import { openSavantSession, type SavantSession } from "./savant-session";

export const VECTOR_LIMITS = { min: 30, max: 60 } as const;

/** The lift stage failed (after the one repair call); `errors` are the readable problems. */
export class LiftError extends Error {
  override name = "LiftError";
  constructor(
    message: string,
    readonly errors: string[] = [],
  ) {
    super(message);
  }
}

export interface LiftOptions {
  /** After lifting, set awaitingReview and stop so a human can edit ir/feature_ir.json (resume re-validates it). */
  review?: boolean;
  fetch?: typeof fetch;
  hostToolchains?: DetectedToolchain[];
  /** Test hook. */
  session?: SavantSession;
  /** Cancels the stage (RunCancelledError); the stage is marked failed so `resume` runs it again. */
  signal?: AbortSignal;
}

export interface LiftChecked {
  ir: FeatureIR;
  vectors: Vector[];
  /** Preset-merge changes, one log line each (SPEC §11.2). */
  overrides: string[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function firstWord(cmd: string): string | null {
  try {
    return splitCommand(cmd)[0] ?? null;
  } catch {
    return null;
  }
}

function checkCommand(label: string, cmd: string, errors: string[]): void {
  let argv: string[];
  try {
    argv = splitCommand(cmd);
  } catch (e) {
    errors.push(label + " " + JSON.stringify(cmd) + ": " + (e instanceof Error ? e.message : String(e)));
    return;
  }
  if (!ALLOWED_BINARIES.has(argv[0] ?? "")) {
    errors.push(label + " " + JSON.stringify(cmd) + ": program " + JSON.stringify(argv[0]) + " is not allowed (allowed: " + [...ALLOWED_BINARIES].join(", ") + ")");
  }
}

/** Code checks on a parsed IR + vectors (SPEC §13.1). Returns readable error lines. */
export function checkLift(ir: FeatureIR, vectors: ReadonlyArray<Vector>, targetLanguage: string): string[] {
  const errors = validateModules(ir);
  if (vectors.length < VECTOR_LIMITS.min || vectors.length > VECTOR_LIMITS.max) {
    errors.push("expected " + VECTOR_LIMITS.min + "–" + VECTOR_LIMITS.max + " vectors, got " + vectors.length);
  }
  const ops = new Set(ir.equivalenceContract.operations.map((o) => o.name));
  const seen = new Set<string>();
  for (const v of vectors) {
    if (seen.has(v.id)) errors.push("duplicate vector id: " + v.id);
    seen.add(v.id);
    if (!ops.has(v.op)) errors.push("vector " + v.id + " uses op " + JSON.stringify(v.op) + ", which is not one of the operations: " + [...ops].join(", "));
  }
  checkCommand("sourceToolchain.oracleCmd", ir.sourceToolchain.oracleCmd, errors);
  if (!getPreset(targetLanguage)) {
    for (const k of ["buildCmd", "testCmd", "oracleCmd"] as const) checkCommand("targetToolchain." + k, ir.targetToolchain[k], errors);
  }
  if (getPreset(targetLanguage)?.id === "go") {
    for (const m of ir.modules) {
      if (m.targetPath.includes("/") || m.testPath.includes("/")) {
        errors.push("module " + m.id + ": Go files must sit in the workspace root (one package), got " + m.targetPath + " and " + m.testPath);
      }
      if (!m.targetPath.endsWith(".go") || m.targetPath.endsWith("_test.go")) errors.push("module " + m.id + ": targetPath must be a .go file that is not a _test.go file: " + m.targetPath);
      if (!m.testPath.endsWith("_test.go")) errors.push("module " + m.id + ": testPath must end in _test.go: " + m.testPath);
      if (!m.testNamePrefix.startsWith("Test")) errors.push("module " + m.id + ": testNamePrefix must start with Test (Go test functions): " + m.testNamePrefix);
    }
  }
  return errors;
}

/**
 * Turn a model answer (or an edited feature_ir.json + vectors) into a checked IR with waves.
 * Never throws: problems come back as readable lines for the repair call.
 */
export function finalizeLift(
  rawObject: unknown,
  ctx: { targetLanguage: string },
): { ok: true; value: LiftChecked } | { ok: false; errors: string[] } {
  if (!isObject(rawObject)) return { ok: false, errors: ["the answer is not a JSON object"] };
  const cleaned = stripNulls(rawObject) as Record<string, unknown>;
  const overrides: string[] = [];
  const preMerge: string[] = [];

  // Preset merge first (SPEC §11.2): the model's targetToolchain only matters for languages without a preset.
  if (typeof cleaned.packageName === "string" && cleaned.packageName.trim() !== "") {
    try {
      const proposed = isObject(cleaned.targetToolchain) ? cleaned.targetToolchain : undefined;
      const merged = mergeToolchain(ctx.targetLanguage, proposed as never, cleaned.packageName);
      cleaned.targetToolchain = merged.spec;
      overrides.push(...merged.overrides);
    } catch (e) {
      preMerge.push("targetToolchain: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  const parsed = LiftOutput.safeParse(cleaned);
  if (!parsed.success) return { ok: false, errors: [...preMerge, ...zodErrors(parsed.error.issues)] };
  const { vectors, ...rest } = parsed.data;
  const ir: FeatureIR = rest;

  const errors = [...preMerge, ...checkLift(ir, vectors, ctx.targetLanguage)];
  if (errors.length === 0) {
    try {
      ir.waves = computeWaves(ir.modules);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ir, vectors, overrides } };
}

/** Same as finalizeLift, starting from the model's text. */
export function checkLiftAnswer(text: string, ctx: { targetLanguage: string }): { ok: true; value: LiftChecked } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
  }
  return finalizeLift(raw, ctx);
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await fs.promises.mkdir(file.replace(/\/[^/]*$/, ""), { recursive: true });
  await fs.promises.writeFile(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

/** Save the checked IR, reset module states, announce it. */
async function commit(run: Run, v: LiftChecked): Promise<void> {
  const { ir, vectors, overrides } = v;
  await writeJson(run.path("ir", "feature_ir.json"), ir);
  await writeJson(run.path("ir", "vectors.json"), vectors);
  for (const o of overrides) await run.events.emit({ type: "log", payload: { level: "info", message: "preset override: " + o } });
  const waves = ir.waves ?? [];
  const wave = waveOf(waves);
  run.state.modules = {};
  for (const m of ir.modules) run.state.modules[m.id] = { status: "pending", wave: wave[m.id] ?? 0, attempts: 0, escalations: 0 };
  await run.save();
  const tc = ir.targetToolchain;
  await run.events.emit({
    type: "ir_lifted",
    payload: {
      modules: ir.modules.map((m) => ({ id: m.id, title: m.title, wave: wave[m.id] ?? 0, dependsOn: m.dependsOn, targetPath: m.targetPath })),
      waves: waves.length,
      features: ir.features.length,
      darkCode: ir.darkCode.length,
      vectors: vectors.length,
      toolchain: { language: tc.language, ...(tc.preset ? { preset: tc.preset } : {}), buildCmd: tc.buildCmd, testCmd: tc.testCmd },
    },
  });
}

async function fail(run: Run, e: unknown): Promise<never> {
  const message = e instanceof LiftError && e.errors.length > 0 ? e.message + "\n" + e.errors.map((x) => "  - " + x).join("\n") : redactError(e);
  try {
    await run.events.emit({ type: "error", payload: { stage: "lift", message } });
    await run.setStage("lift", "failed", message);
  } catch {
    // keep the original error
  }
  throw e;
}

/** SPEC §13.1. Throws LiftError (or the Savant error) after marking the stage failed. */
export async function lift(run: Run, opts: LiftOptions = {}): Promise<FeatureIR> {
  await run.setStage("lift", "running");
  try {
    if (run.state.stages.pack.status !== "done") throw new Error("pack has not finished for this run; run `submigrate pack` (or `submigrate resume " + run.id + "`) first");
    const session = opts.session ?? (await openSavantSession(run, { fetch: opts.fetch, ...(opts.signal ? { signal: opts.signal } : {}) }));
    const target = run.state.target;
    const hosts = opts.hostToolchains ?? (await detectToolchains());
    const task = liftTask({
      sourceLanguage: run.state.sourceLanguage,
      targetLanguage: target.language,
      ...(target.framework ? { framework: target.framework } : {}),
      ...(getPreset(target.language) ? { preset: getPreset(target.language)! } : {}),
      hostToolchains: hosts,
    });
    await fs.promises.mkdir(run.path("ir"), { recursive: true });

    const first = await session.call("lift", task, { effort: "high", maxTokens: 100_000 });
    await fs.promises.writeFile(run.path("ir", "lift_raw.md"), first.text, "utf8");
    let checked = checkLiftAnswer(first.text, { targetLanguage: target.language });

    if (!checked.ok) {
      await run.events.emit({
        type: "log",
        payload: { level: "warn", message: "lift answer failed " + checked.errors.length + " check(s); asking Savant to repair it once: " + checked.errors.slice(0, 3).join(" | ") },
      });
      const second = await session.call("lift-repair", liftRepairTask(checked.errors, first.text), { effort: "high", maxTokens: 100_000 });
      await fs.promises.writeFile(run.path("ir", "lift_raw.md"), first.text + "\n\n<!-- lift-repair answer -->\n\n" + second.text, "utf8");
      checked = checkLiftAnswer(second.text, { targetLanguage: target.language });
      if (!checked.ok) throw new LiftError("lift failed: the repaired answer still has problems", checked.errors);
    }

    await commit(run, checked.value);
    if (opts.review) {
      run.state.awaitingReview = true;
      await run.save();
      await run.events.emit({ type: "log", payload: { level: "info", message: "review mode: edit " + run.path("ir", "feature_ir.json") + " then run `submigrate resume " + run.id + "`" } });
    } else if (run.state.awaitingReview) {
      delete run.state.awaitingReview;
      await run.save();
    }
    await run.setStage("lift", "done");
    return checked.value.ir;
  } catch (e) {
    return fail(run, e);
  }
}

/** Read the lifted IR + vectors back from disk (no validation beyond the schema). */
export async function readIR(run: Run): Promise<{ ir: FeatureIR; vectors: Vector[] }> {
  const irRaw = JSON.parse(await fs.promises.readFile(run.path("ir", "feature_ir.json"), "utf8")) as unknown;
  const vecRaw = JSON.parse(await fs.promises.readFile(run.path("ir", "vectors.json"), "utf8")) as unknown;
  const ir = LiftOutput.omit({ vectors: true }).parse(irRaw) as FeatureIR;
  const vectors = z.array(Vector).parse(vecRaw);
  if (Array.isArray((irRaw as { waves?: unknown }).waves)) ir.waves = (irRaw as { waves: string[][] }).waves;
  return { ir, vectors };
}

/** `resume` after review mode: re-validate the edited IR, recompute waves, clear awaitingReview. */
export async function revalidateIR(run: Run): Promise<FeatureIR> {
  try {
    let raw: Record<string, unknown>;
    try {
      const ir = JSON.parse(await fs.promises.readFile(run.path("ir", "feature_ir.json"), "utf8")) as unknown;
      const vectors = JSON.parse(await fs.promises.readFile(run.path("ir", "vectors.json"), "utf8")) as unknown;
      if (!isObject(ir)) throw new Error("ir/feature_ir.json is not a JSON object");
      raw = { ...ir, vectors };
    } catch (e) {
      throw new LiftError("cannot read the edited IR: " + (e instanceof Error ? e.message : String(e)));
    }
    const checked = finalizeLift(raw, { targetLanguage: run.state.target.language });
    if (!checked.ok) throw new LiftError("the edited IR is not valid", checked.errors);
    await commit(run, checked.value);
    delete run.state.awaitingReview;
    await run.save();
    if (run.state.stages.lift.status !== "done") await run.setStage("lift", "done");
    return checked.value.ir;
  } catch (e) {
    const message = e instanceof LiftError && e.errors.length > 0 ? e.message + "\n" + e.errors.map((x) => "  - " + x).join("\n") : redactError(e);
    await run.events.emit({ type: "error", payload: { stage: "lift", message } }).catch(() => undefined);
    throw e;
  }
}
