// Task templates for the lift/red side of the pipeline (SPEC §14.4). The system prompt itself lives in
// ./system-prompt.ts (exact SPEC §14.1 text, never built dynamically); worker/oracle-question builders live in ./prompts-lower.ts.
import type { DetectedToolchain, FeatureIR, ModuleSpec } from "@submigrate/schemas";
import { tail } from "../util/proc";
import type { Preset } from "../toolchain/presets";
import { renderFileBlocks, type FileBlock } from "./fileblocks";

/** FILE-block paths starting with this go to runs/<id>/oracle/ (the source oracle); every other path goes to the workspace. */
export const SOURCE_ORACLE_DIR = "oracle/";

/** ≈ 12K tokens of build/test output (SPEC §13.2). */
export const MAX_FAILURE_TAIL_CHARS = 48_000;

const LIFT_SHAPE_HEAD = `{
  "schemaVersion": 1,
  "projectName": string,
  "summary": string,                       // 2–5 sentences: what the library does
  "sourceLanguage": string,
  "targetLanguage": string,
  "targetFramework"?: string,
  "packageName": string,                   // target package / crate / module name (short, lowercase)
  "sourceToolchain": {                     // how to run a small program that calls the ORIGINAL library
    "language": string,
    "oracleFile": string,                  // file name inside the oracle folder, e.g. "submigrate_oracle_source.py"
    "oracleCmd": string,                   // run with the oracle folder as cwd; plain command, no shell syntax, e.g. "python3 submigrate_oracle_source.py"
    "env"?: { [name: string]: string }     // e.g. { "PYTHONPATH": "<sourceDir>" } — <sourceDir> is replaced by the repo folder
  },`;

const LIFT_SHAPE_TARGET_PRESET = `  "targetToolchain": { "language": string },   // a preset (below) supplies everything else — write only the language`;

const LIFT_SHAPE_TARGET_FULL = `  "targetToolchain": {
    "language": string,
    "manifestFiles": { [relativePath: string]: string },   // e.g. "go.mod" → file content
    "setupCmds": string[],                  // run once after the manifests are written (may be empty)
    "buildCmd": string,                     // MUST compile the code AND the tests without running tests
    "testCmd": string,
    "testParser": "go-json" | "cargo" | "vitest-json" | "pytest" | "exit-code",
    "stubBody": string,                     // body of a not-yet-implemented function
    "oracleFile": string,                   // where the target oracle program lives (relative to the workspace)
    "oracleCmd": string                     // runs the target oracle (stdin → stdout)
  },`;

const LIFT_SHAPE_TAIL = `
  "features": [{ "id": string, "title": string, "description": string, "evidence": string[] }],   // evidence = file:line, test names
  "crossLanguageShiftNotes": string[],     // e.g. "dynamic dict nodes → tagged struct ASTNode"
  "globalTypes": [{ "name": string, "targetPath": string, "definition": string, "notes"?: string }],   // shared types, complete declarations
  "modules": [{
    "id": string,                          // unique, [a-z0-9_-]+
    "title": string,
    "targetPath": string,                  // relative to the workspace
    "testPath": string,                    // relative to the workspace
    "testNamePrefix": string,              // every test in testPath starts with this, e.g. "TestLexer"
    "sourceFiles": string[],               // original files this module replaces
    "dependsOn": string[],                 // module ids
    "publicSignatures": string[],          // exact declarations in the target language
    "behavioralRules": string[],
    "edgeCasesFromHumanTests": string[],   // each with a reference, e.g. "tests/test_lexer.py::test_unicode"
    "gitHistoryHazards": string[],         // each with a commit hash
    "untestedDarkBehaviors": string[]
  }],
  "darkCode": [{ "description": string, "sourceRef": string, "coveredByModule"?: string }],
  "equivalenceContract": {
    "operations": [{ "name": string, "description": string, "argsSchema": string, "sourceCall": string, "targetCall": string }],
    "errorCategories": string[],           // e.g. ["lexer", "parse", "type", "arity", "unknown_function"]
    "errorMapping": { "source": string, "target": string },   // prose: how each side maps its errors to the categories
    "notes": string[]                      // e.g. number formatting rules
  },
  "vectors": [{ "id": string, "op": string, "args": unknown[], "why": string, "ref"?: string }]   // inputs only, no expected outputs
}`;

export interface LiftTaskInput {
  sourceLanguage: string;
  targetLanguage: string;
  framework?: string;
  /** The preset for the target language, when one exists. */
  preset?: Preset;
  hostToolchains: ReadonlyArray<Pick<DetectedToolchain, "name" | "version">>;
}

/** What the toolchain preset looks like to the model (SPEC §14.4 "preset summary"). */
export function presetSummary(preset: Preset | undefined, targetLanguage: string): string {
  if (!preset) {
    return "No preset exists for " + targetLanguage + ": propose sourceToolchain and targetToolchain yourself, using only tools from the host list below.";
  }
  const tc = preset.toolchain("PACKAGE");
  return [
    "Preset: " + preset.id + " (test framework: " + preset.testFramework + ")",
    preset.layoutRules,
    "Build command (compiles code AND tests, does not run them): " + tc.buildCmd,
    "Test command: " + tc.testCmd,
    "Stub body for unimplemented functions: " + tc.stubBody,
    "Target oracle file: " + tc.oracleFile + " (run as: " + tc.oracleCmd + ")",
    "Manifest files we write for you: " + Object.keys(tc.manifestFiles).join(", ") + " (do not list them in modules)",
  ].join("\n");
}

function hostList(hosts: LiftTaskInput["hostToolchains"]): string {
  if (hosts.length === 0) return "(none detected)";
  return hosts.map((h) => h.name + " — " + h.version).join("; ");
}

/** SPEC §14.4 LIFT. */
export function liftTask(a: LiftTaskInput): string {
  const shape = LIFT_SHAPE_HEAD + "\n" + (a.preset ? LIFT_SHAPE_TARGET_PRESET : LIFT_SHAPE_TARGET_FULL) + LIFT_SHAPE_TAIL;
  const fw = a.framework ? " (" + a.framework + ")" : "";
  return [
    "TASK: LIFT",
    "Plan the migration of the repository in the archive from " + a.sourceLanguage + " to " + a.targetLanguage + fw + ".",
    "Do not write implementation code yet. Output ONE JSON object with this shape:",
    shape,
    "",
    "Toolchain facts (we will use exactly these; design files to fit them):",
    presetSummary(a.preset, a.targetLanguage),
    "Host toolchains available: " + hostList(a.hostToolchains),
    "",
    "Rules:",
    "1. 3–12 modules. Each module = one target source file + one test file. Group small source files together.",
    "2. publicSignatures are exact, compilable " + a.targetLanguage + " declarations. Shared types go in globalTypes.",
    "3. dependsOn forms a DAG (no cycles). Leaf modules have dependsOn = [].",
    "4. testNamePrefix is unique per module; every test in that module's test file will start with it.",
    "5. Use SECTION 1 (human tests) to find the behaviors that matter. List them in edgeCasesFromHumanTests with references.",
    "6. Use SECTION 3 (git history) to find past bugs and regressions. List them in gitHistoryHazards with commit hashes.",
    "7. List source behaviors that no human test covers in untestedDarkBehaviors (per module) and darkCode (global).",
    "8. equivalenceContract: 1–4 public operations that cover the library's main behavior, with JSON-serializable args and results. Define errorCategories and how each side maps its errors to them.",
    "9. vectors: 30–60 inputs, WITHOUT expected outputs. Cover normal cases, every listed edge case and hazard, and error cases. Prefer inputs taken from the human tests and set ref to the test they come from.",
    "10. Every vector.op is the name of one of equivalenceContract.operations. Vector ids are unique. Every vector's args is a JSON array.",
    "11. Every module id matches [a-z0-9_-]+. All paths are relative to the workspace, with no leading / and no ..; targetPath and testPath of different modules never collide, and no globalTypes targetPath equals a module file.",
    "12. Output exactly one JSON object inside a single json code fence and nothing else.",
  ].join("\n");
}

/** Longest previous answer pasted into a repair prompt (chars). */
export const MAX_PREVIOUS_ANSWER_CHARS = 120_000;

/**
 * SPEC §14.4 LIFT-REPAIR. Each Savant call starts from the archive alone, so the previous answer is pasted in
 * (SPEC's template only lists the errors; without the answer the model cannot "correct" anything).
 */
export function liftRepairTask(errors: ReadonlyArray<string>, previousAnswer?: string): string {
  const prev = previousAnswer?.trim() ? previousAnswer.trim() : "";
  return [
    "TASK: LIFT REPAIR",
    ...(prev ? ["Your previous answer was:", prev.length > MAX_PREVIOUS_ANSWER_CHARS ? prev.slice(0, MAX_PREVIOUS_ANSWER_CHARS) + "\n[… cut]" : prev, ""] : []),
    "Your JSON failed validation:",
    ...errors.map((e) => "- " + e),
    "Output the complete corrected JSON object (same shape, including vectors) inside a single json code fence.",
  ].join("\n");
}

// ───────────────────────── RED ─────────────────────────

/** Files the RED call must write: shared-type files, then each module's targetPath and testPath, then language glue. */
export function redFileList(ir: Pick<FeatureIR, "globalTypes" | "modules" | "packageName">, preset: Preset | undefined, existing: ReadonlyArray<string> = []): string[] {
  const out: string[] = [];
  const add = (p: string): void => {
    if (!out.includes(p) && !existing.includes(p)) out.push(p);
  };
  for (const g of ir.globalTypes) add(g.targetPath);
  for (const m of ir.modules) {
    add(m.targetPath);
    add(m.testPath);
  }
  if (preset?.id === "rust") add("src/lib.rs");
  if (preset?.id === "python") add(ir.packageName.replace(/-/g, "_") + "/__init__.py");
  return out;
}

export interface RedTaskInput {
  ir: FeatureIR;
  preset?: Preset;
  /** Files that already exist in the workspace (manifests, guard). They are listed as "do not write". */
  existingFiles?: ReadonlyArray<string>;
}

function testFramework(a: RedTaskInput): string {
  return a.preset ? a.preset.testFramework : "the test framework named by testCmd (" + a.ir.targetToolchain.testCmd + ")";
}

/** SPEC §14.4 RED. */
export function redTask(a: RedTaskInput): string {
  const tc = a.ir.targetToolchain;
  const existing = a.existingFiles ?? [];
  const files = redFileList(a.ir, a.preset, existing);
  const rules = [
    "1. Every publicSignature exists exactly as written. Function bodies are stubs: " + tc.stubBody + ".",
    "2. Shared types are complete (fields, enums, error types) — they are NOT stubs.",
    "3. Tests use only " + testFramework(a) + " and the standard library. No network, no files, no randomness, no sleeps.",
    "4. 5–15 tests per module. Every test name starts with the module's testNamePrefix. Each test checks one behavior from behavioralRules, edgeCasesFromHumanTests or gitHistoryHazards; put the reference in a comment above the test.",
    "5. Expected values must come from the human tests or the original source in the archive. Never guess. If unsure, leave that case out.",
  ];
  if (a.preset?.id === "go") {
    rules.push("6. The first line of every test function is: defer submigrateGuard(t). The guard file already exists; don't write it.");
  }
  rules.push((rules.length + 1) + ". The project must compile with: " + tc.buildCmd + " (that command compiles the tests too, so every import must be used and every test must type-check).");
  return [
    "TASK: RED BASELINE",
    "Approved blueprint (feature_ir.json):",
    JSON.stringify(a.ir, null, 2),
    "",
    "Write the target project skeleton and its tests. Output FILE blocks only. Write exactly these files:",
    ...files.map((f) => "- " + f),
    existing.length > 0 ? "These files already exist — do not write them: " + existing.join(", ") : "",
    "",
    "Rules:",
    ...rules,
    "",
    "Format of every file:",
    "=== FILE: path/relative/to/workspace.ext ===",
    "<entire file content>",
    "=== END FILE ===",
  ]
    .filter((l, i, all) => !(l === "" && all[i - 1] === ""))
    .join("\n");
}

export interface RedHealTaskInput {
  buildCmd: string;
  buildOutput: string;
  /** Extra facts for the model, e.g. "These expected files are missing: …". */
  note?: string;
  /** The files as they are on disk now (the model does not see its earlier answer). */
  currentFiles: ReadonlyArray<FileBlock>;
  round: number;
}

/** SPEC §14.4 RED-HEAL (plus the current files, because each call starts from the archive alone). */
export function redHealTask(a: RedHealTaskInput): string {
  return [
    "TASK: RED HEAL",
    "The build failed (round " + a.round + ") with this output of `" + a.buildCmd + "`:",
    tail(a.buildOutput, MAX_FAILURE_TAIL_CHARS),
    "",
    ...(a.note ? [a.note, ""] : []),
    "Current files in the workspace:",
    renderFileBlocks(a.currentFiles),
    "Return FILE blocks only for files that need changes, each one complete (whole file, no diffs). Keep every signature from the blueprint and keep the stub bodies as stubs.",
  ].join("\n");
}

// ───────────────────────── ORACLES ─────────────────────────

/** SPEC §8.6, repeated in the ORACLES task. */
export const ORACLE_IO_CONTRACT = `stdin: one JSON object: { "iterations": 50, "vectors": [ { "id": "v01", "op": "search", "args": ["foo.bar", { "foo": { "bar": 42 } }] } ] }
stdout: exactly one JSON object and nothing else (logs go to stderr):
{ "results": [ { "id": "v01", "ok": true, "value": 42 }, { "id": "v02", "ok": false, "errorCategory": "parse", "errorMessage": "Expecting: identifier" } ], "iterations": 50, "elapsedMs": 12.7 }
Rules:
- "results" come from the first iteration, one entry per vector, in input order. A result has "ok", and either "value" (JSON-serializable) or "errorCategory" + "errorMessage".
- "elapsedMs" = time to run ALL vectors × iterations, measured INSIDE the process with a monotonic clock. It excludes process start-up and reading stdin.
- An unexpected exception → ok: false, errorCategory: "internal".`;

function publicApi(ir: Pick<FeatureIR, "globalTypes" | "modules">): string {
  const types = ir.globalTypes.map((g) => "// " + g.name + " (" + g.targetPath + ")\n" + g.definition);
  const sigs = ir.modules.map((m: ModuleSpec) => "// module " + m.id + " (" + m.targetPath + ")\n" + m.publicSignatures.join("\n"));
  return [...types, ...sigs].join("\n\n");
}

function oracleSpecs(ir: FeatureIR): string[] {
  const src = ir.sourceToolchain;
  const tgt = ir.targetToolchain;
  const env = src.env && Object.keys(src.env).length > 0 ? " with env " + JSON.stringify(src.env) : "";
  return [
    "Source program (" + ir.sourceLanguage + ", file " + SOURCE_ORACLE_DIR + src.oracleFile + ", run as `" + src.oracleCmd + "`" + env + ") calls the ORIGINAL library:",
    ...ir.equivalenceContract.operations.map((o) => "- " + o.name + ": " + o.sourceCall + " — args: " + o.argsSchema),
    "Target program (" + ir.targetLanguage + ", file " + tgt.oracleFile + ", run as `" + tgt.oracleCmd + "`) calls the migrated package \"" + ir.packageName + "\":",
    ...ir.equivalenceContract.operations.map((o) => "- " + o.name + ": " + o.targetCall + " — args: " + o.argsSchema),
    "Map errors to these categories: " + ir.equivalenceContract.errorCategories.join(", ") + ".",
    "Source error mapping: " + ir.equivalenceContract.errorMapping.source,
    "Target error mapping: " + ir.equivalenceContract.errorMapping.target,
    ...(ir.equivalenceContract.notes.length > 0 ? ["Notes:", ...ir.equivalenceContract.notes.map((n) => "- " + n)] : []),
  ];
}

/** SPEC §14.4 ORACLES: write the source and target oracle programs. */
export function oraclesTask(ir: FeatureIR): string {
  return [
    "TASK: ORACLES",
    "Write two programs following this I/O contract:",
    ORACLE_IO_CONTRACT,
    "",
    ...oracleSpecs(ir),
    "Time only the vector loop with a monotonic clock. Print nothing else to stdout.",
    "",
    "Final public API of the migrated package (signatures + shared types):",
    publicApi(ir),
    "",
    "Output FILE blocks only: one for " + SOURCE_ORACLE_DIR + ir.sourceToolchain.oracleFile + " and one for " + ir.targetToolchain.oracleFile + ".",
  ].join("\n");
}

export interface OracleHealTaskInput {
  ir: FeatureIR;
  /** Which program failed and the command output (build error, bad stdout, crash). */
  failures: ReadonlyArray<{ which: "source" | "target"; cmd: string; output: string }>;
  currentFiles: ReadonlyArray<FileBlock>;
}

/** Fix oracle programs that do not build or do not follow the I/O contract. */
export function oracleHealTask(a: OracleHealTaskInput): string {
  return [
    "TASK: ORACLE HEAL",
    "These oracle programs do not work. The I/O contract is:",
    ORACLE_IO_CONTRACT,
    "",
    ...a.failures.flatMap((f) => ["The " + f.which + " oracle failed when run as `" + f.cmd + "`:", tail(f.output, MAX_FAILURE_TAIL_CHARS), ""]),
    "Current oracle files:",
    renderFileBlocks(a.currentFiles),
    ...oracleSpecs(a.ir),
    "",
    "Return FILE blocks only for the oracle files that need changes, each one complete. Do not change the migrated package.",
  ].join("\n");
}
