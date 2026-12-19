// Prompt templates for the LOWER stage and the oracle (SPEC §14.4–14.6). Exact wording — tests snapshot it.
// Placeholders are filled by the functions below; everything else is fixed text.

const TAIL_TOKENS = 12_000; // SPEC §14.4: failure output tail ≤ 12K tokens (est. 4 chars/token)
const MAX_MISMATCHES = 10;

export interface QaPair {
  question: string;
  answer: string;
}

export interface TaskFile {
  path: string;
  content: string;
}

/** One FILE block (SPEC §14.2). Always ends with a newline. */
export function fileBlock(path: string, content: string): string {
  const body = content.endsWith("\n") ? content : content + "\n";
  return "=== FILE: " + path + " ===\n" + body + "=== END FILE ===\n";
}

export function fileBlocksText(files: readonly TaskFile[]): string {
  return files.map((f) => fileBlock(f.path, f.content)).join("");
}

/** Keep the end of long output (errors are at the bottom), with a marker line when something was cut. */
export function tailText(text: string, maxTokens = TAIL_TOKENS): string {
  const max = maxTokens * 4;
  if (text.length <= max) return text;
  return "[… output cut, showing the last ~" + maxTokens + " est. tokens …]\n" + text.slice(text.length - max);
}

// ───────────────────────── oracle / chat (§14.4) ─────────────────────────

export interface OracleTaskInput {
  moduleId: string;
  /** The module's target file, when known. */
  targetPath?: string;
  targetLanguage: string;
  question: string;
}

const ORACLE_TAIL =
  "Answer from the archive. Name the functions, files (file:line), tests or commits that prove your answer. " +
  "If the archive doesn't contain the answer, say \"not in archive\".";

export function oracleTask(i: OracleTaskInput): string {
  const where = i.targetPath ? " (" + i.targetPath + ")" : "";
  return (
    "TASK: ORACLE QUESTION\n" +
    "A coder implementing module \"" + i.moduleId + "\"" + where + " in " + i.targetLanguage + " asks:\n" +
    i.question.trim() + "\n" +
    ORACLE_TAIL + " Max 200 words. No code longer than 15 lines.\n"
  );
}

export interface ChatTaskInput {
  question: string;
  /** Earlier Q&A pairs, oldest first. Only the last 6 are used. */
  history?: readonly QaPair[];
}

export function chatTask(i: ChatTaskInput): string {
  let s =
    "TASK: CHAT\n" +
    "A developer reviewing this migration asks:\n" +
    i.question.trim() + "\n" +
    ORACLE_TAIL + " Max 300 words. No code longer than 15 lines.\n";
  const hist = (i.history ?? []).slice(-6);
  if (hist.length > 0) {
    s += "\nEarlier questions in this conversation (oldest first):\n";
    for (const h of hist) s += "Q: " + h.question.trim() + "\nA: " + h.answer.trim() + "\n";
  }
  return s;
}

// ───────────────────────── escalation (§14.4) ─────────────────────────

export interface EscalationTaskInput {
  moduleId: string;
  /** Build/test output; only the last ~12K est. tokens are kept. */
  failureOutput: string;
  /** The module's blueprint entry (a ModuleSpec or its JSON text). */
  moduleSpec: unknown;
  /** Module file, its test file, shared type files, files of dependsOn modules. */
  files: readonly TaskFile[];
  /** Module file + dependsOn module files. */
  allowedPaths: readonly string[];
  testPath: string;
}

export function escalationTask(i: EscalationTaskInput): string {
  const spec = typeof i.moduleSpec === "string" ? i.moduleSpec : JSON.stringify(i.moduleSpec, null, 2);
  return (
    "TASK: ESCALATION FIX\n" +
    "Module \"" + i.moduleId + "\" still fails after 2 worker attempts.\n" +
    "Failure output:\n" +
    tailText(i.failureOutput).replace(/\n+$/, "") + "\n" +
    "Blueprint entry:\n" +
    spec + "\n" +
    "Current files:\n" +
    fileBlocksText(i.files) + "\n" +
    "Find the real cause using the whole archive. Return complete corrected files as FILE blocks.\n" +
    "You may change: " + i.allowedPaths.join(", ") + ".\n" +
    "You may change " + i.testPath + " ONLY if a test contradicts the original behavior in the archive. " +
    "Then also output one line per change:\n" +
    "TEST_AMENDMENT: " + i.testPath + ": <reason with file:line or test reference>\n"
  );
}

// ───────────────────────── mismatch fix (§14.4) ─────────────────────────

export interface MismatchInput {
  input: unknown;
  sourceOutput: unknown;
  targetOutput: unknown;
  diff: readonly string[];
}

export interface MismatchFixTaskInput {
  /** Only the first 10 are used. */
  mismatches: readonly MismatchInput[];
  files: readonly TaskFile[];
  /** The module files that may change. */
  allowedPaths: readonly string[];
}

export function mismatchFixTask(i: MismatchFixTaskInput): string {
  const shown = i.mismatches.slice(0, MAX_MISMATCHES).map((m) => ({
    input: m.input,
    "source output": m.sourceOutput,
    "target output": m.targetOutput,
    diff: m.diff,
  }));
  return (
    "TASK: MISMATCH FIX\n" +
    "These vectors produce different results in the original and the migrated code:\n" +
    JSON.stringify(shown, null, 2) + "\n" +
    "The original is the ground truth.\n" +
    "Current files:\n" +
    fileBlocksText(i.files) + "\n" +
    "Find the cause using the archive and return corrected files as FILE blocks.\n" +
    "You may change: " + i.allowedPaths.join(", ") + ".\n" +
    "Change an oracle file only if you can show it is the oracle that's wrong.\n"
  );
}

// ───────────────────────── savant worker (one warm call per attempt) ─────────────────────────

export interface DirectWorkerTaskInput {
  /** The module's work order (§14.6); its "Current stub" section holds the file as it is now. */
  workOrder: string;
  targetPath: string;
  /** Build or test failure from the last attempt; absent on the first attempt. */
  problem?: string;
}

export function directWorkerTask(i: DirectWorkerTaskInput): string {
  return (
    (i.problem ? "TASK: FIX ONE MODULE\n" : "TASK: IMPLEMENT ONE MODULE\n") +
    "You are the coder for one module of this migration. The archive above is the whole original repository with its tests and git history: use it as the ground truth for behavior.\n\n" +
    i.workOrder.replace(/\n+$/, "") + "\n\n" +
    (i.problem ? "Problem after the last attempt (the file shown under \"Current stub\" is that attempt):\n" + tailText(i.problem).replace(/\n+$/, "") + "\n\n" : "") +
    "Return exactly one FILE block with the complete " + (i.problem ? "corrected " : "") + "content of " + i.targetPath + ", in exactly this format (no code fence):\n" +
    "=== FILE: " + i.targetPath + " ===\n<the whole file>\n=== END FILE ===\n" +
    "Keep every public signature from the work order. Do not write any other file; tests are read-only.\n" +
    "After the FILE block, write one line starting with \"DONE:\" (1–2 sentences on what you did).\n"
  );
}

// ───────────────────────── original fixtures (data-driven test cases) ─────────────────────────

export const FIXTURE_DIR = "testdata/fixtures";
export const FIXTURE_REPORT = ".submigrate/fixture-report.json";

export interface FixturesTaskInput {
  targetLanguage: string;
  /** Workspace files of the migrated project (module files), or just their public signatures when too big. */
  files: readonly TaskFile[];
  signatures?: string;
  /** Paths the new test file must not use. */
  takenPaths: readonly string[];
  /** Heal round: build/test output of the previous fixture test. */
  problem?: string;
  previous?: TaskFile;
}

export function fixturesTask(i: FixturesTaskInput): string {
  return (
    "TASK: ORIGINAL TEST FIXTURES\n" +
    "The migrated " + i.targetLanguage + " project below already passes its own unit tests. Check it against the ORIGINAL project's data-driven test fixtures:\n" +
    "files in the archive's human tests that hold many cases as data (inputs plus expected outputs or expected errors) and that the original tests load and run, e.g. JSON/YAML/text case files.\n\n" +
    "If the original has no such fixtures, reply with exactly one line: FIXTURES: NONE\n\n" +
    "Otherwise:\n" +
    "1. List every fixture file the original tests run, one per line, with its path exactly as in the archive: FIXTURES: <path>\n" +
    "   SubMigrate copies each one to " + FIXTURE_DIR + "/<that same path> inside the project.\n" +
    "2. Write ONE new " + i.targetLanguage + " test file that, for every case in every listed fixture file (read from " + FIXTURE_DIR + "/…, relative to the project root, which is the working directory when tests run):\n" +
    "   - runs the case through the migrated project's PUBLIC API, with the comparison and error rules the original test harness uses (read it in the archive);\n" +
    "   - compares results the way a user would see them: when fixture values are JSON, encode the actual result to JSON, decode it again and compare it with the expected value (key order ignored, numbers by value). For example, a nil or missing list that encodes as null does NOT equal [];\n" +
    "   - never stops at the first failure and never crashes on one case (catch errors/panics per case);\n" +
    "   - skips the case kinds the original harness skips (e.g. benchmarks);\n" +
    "   - writes a JSON report to " + FIXTURE_REPORT + " (create the folder): {\"cases\":[{\"file\":\"<fixture path>\",\"case\":\"<short input description>\",\"ok\":true|false,\"expected\":\"<text>\",\"got\":\"<text>\"}]};\n" +
    "   - is ONE top-level test whose name contains SubmigrateFixtures (Go: func TestSubmigrateFixtures; Python: def test_submigrate_fixtures; Rust: fn submigrate_fixtures; JS/TS: test(\"SubmigrateFixtures\")), which fails when any case fails.\n" +
    "   Use only the standard library and what the project already depends on. Do not use these paths: " + i.takenPaths.join(", ") + ".\n" +
    "Return the test file as one FILE block (=== FILE: <path> === … === END FILE ===).\n\n" +
    (i.problem && i.previous
      ? "Your previous fixture test did not build or crashed. Fix it.\nPrevious file:\n" + fileBlocksText([i.previous]) + "\nOutput:\n" + tailText(i.problem).replace(/\n+$/, "") + "\n\n"
      : "") +
    "The migrated project:\n" +
    (i.files.length > 0 ? fileBlocksText(i.files) : "") +
    (i.signatures ? "Public signatures:\n" + i.signatures + "\n" : "")
  );
}

export interface FixtureFailure {
  file: string;
  case: string;
  expected: string;
  got: string;
}

export interface FixtureFixTaskInput {
  failures: readonly FixtureFailure[];
  failingCount: number;
  totalCount: number;
  files: readonly TaskFile[];
  allowedPaths: readonly string[];
  testPath: string;
}

export function fixtureFixTask(i: FixtureFixTaskInput): string {
  return (
    "TASK: FIXTURE FIX\n" +
    "The migrated project passes its own unit tests, but " + i.failingCount + " of " + i.totalCount +
    " cases from the ORIGINAL project's test fixtures fail when run through its public API (test: " + i.testPath + "). The original is the ground truth.\n" +
    "Failing cases (up to " + i.failures.length + " shown):\n" +
    JSON.stringify(i.failures, null, 1) + "\n\n" +
    "Current files:\n" +
    fileBlocksText(i.files) + "\n" +
    "Find the real causes using the archive (the original implementation and its tests) and return complete corrected files as FILE blocks (=== FILE: <path> === … === END FILE ===).\n" +
    "You may change: " + i.allowedPaths.join(", ") + ". Never change tests or fixtures. Keep every public signature. Do not break other behavior.\n"
  );
}

// ───────────────────────── worker system prompt (§14.5) ─────────────────────────

export function workerSystem(sourceLanguage: string, targetLanguage: string): string {
  return (
    "You are a senior " + targetLanguage + " engineer on a migration team. You implement ONE module of a codebase that is being migrated from " +
    sourceLanguage + " to " + targetLanguage + ".\n" +
    "\n" +
    "Rules:\n" +
    "- Write idiomatic " + targetLanguage + ". Keep every public signature in your work order exactly as written.\n" +
    "- You may only write the files listed under \"You may write\". Never edit tests, manifests or shared type files.\n" +
    "- Use read_file to read dependency modules and the original source files.\n" +
    "- When you are unsure about behavior outside your file — callers, shared state, why an odd check exists, what a human test expects — call query_global_oracle. " +
    "It can see the entire original repository, all its tests and its full git history. " +
    "If your work order lists edge cases or git hazards, ask at least one question to confirm them before you finish.\n" +
    "- Write the complete file with write_file (no partial edits).\n" +
    "- Then reply with 1–3 sentences starting with \"DONE:\".\n" +
    "- Don't try to run builds. The orchestrator builds and tests after your turn and will send you any errors.\n"
  );
}

// ───────────────────────── work order (§14.6) ─────────────────────────

export interface WorkOrderModule {
  id: string;
  title: string;
  targetPath: string;
  testPath: string;
  sourceFiles: readonly string[];
  publicSignatures: readonly string[];
  behavioralRules: readonly string[];
  edgeCasesFromHumanTests: readonly string[];
  gitHistoryHazards: readonly string[];
  untestedDarkBehaviors: readonly string[];
}

export interface WorkOrderParts {
  module: WorkOrderModule;
  wave: number;
  /** Paths the worker may write (normally [module.targetPath]). */
  allowedWritePaths: readonly string[];
  globalTypes: readonly { name: string; targetPath: string; definition: string }[];
  crossLanguageShiftNotes: readonly string[];
  dependencies: readonly { id: string; targetPath: string; publicSignatures: readonly string[] }[];
  /** Current content of module.targetPath (the stub). */
  stub: string;
  /** Test file content; omitted → the test names are listed instead. */
  testFile?: string;
  testNames?: readonly string[];
  /** Original source files; omitted → only the paths are listed. */
  sources?: readonly TaskFile[];
}

/** A code fence longer than any backtick run inside the content. */
export function fence(content: string, lang = ""): string {
  let n = 3;
  for (const m of content.matchAll(/`+/g)) n = Math.max(n, m[0].length + 1);
  const ticks = "`".repeat(n);
  const body = content.replace(/\n+$/, "");
  return ticks + lang + "\n" + (body === "" ? "" : body + "\n") + ticks;
}

const bullets = (items: readonly string[]): string => (items.length > 0 ? items.map((s) => "- " + s).join("\n") : "(none)");

export function workOrderText(p: WorkOrderParts): string {
  const m = p.module;
  const out: string[] = [];
  out.push("# Work order: module " + m.id + " — " + m.title + " (wave " + p.wave + ")");
  out.push(
    "## Goal\nImplement " + m.targetPath + " so the tests in " + m.testPath + " pass and behavior matches the original " +
      (m.sourceFiles.length > 0 ? m.sourceFiles.join(", ") : "source") + ".",
  );
  out.push("## You may write\n" + bullets(p.allowedWritePaths));
  out.push("## Public API (locked — keep exactly)\n" + (m.publicSignatures.length > 0 ? fence(m.publicSignatures.join("\n")) : "(none)"));
  out.push(
    "## Shared types (locked)\n" +
      (p.globalTypes.length > 0 ? p.globalTypes.map((g) => "### " + g.name + " (" + g.targetPath + ")\n" + fence(g.definition)).join("\n\n") : "(none)"),
  );
  out.push("## Behavior rules\n" + bullets(m.behavioralRules));
  out.push("## Edge cases from human tests\n" + bullets(m.edgeCasesFromHumanTests));
  out.push("## Git history hazards\n" + bullets(m.gitHistoryHazards));
  out.push("## Untested behaviors to preserve\n" + bullets(m.untestedDarkBehaviors));
  out.push("## Cross-language notes\n" + bullets(p.crossLanguageShiftNotes));
  out.push(
    "## Dependencies (already implemented — read them with read_file)\n" +
      bullets(p.dependencies.map((d) => d.id + ": " + d.targetPath + " — " + (d.publicSignatures.length > 0 ? d.publicSignatures.join("; ") : "(no public signatures)"))),
  );
  out.push("## Current stub\n### " + m.targetPath + "\n" + fence(p.stub));
  if (p.testFile !== undefined) {
    out.push("## Tests you must pass (read-only)\n### " + m.testPath + "\n" + fence(p.testFile));
  } else {
    out.push(
      "## Tests you must pass (read-only)\n" + m.testPath + " is too large to include. Read it with read_file. Its tests:\n" + bullets(p.testNames ?? []),
    );
  }
  if (p.sources !== undefined) {
    out.push("## Original source\n" + (p.sources.length > 0 ? p.sources.map((f) => "### " + f.path + "\n" + fence(f.content)).join("\n\n") : "(none)"));
  } else {
    out.push(
      "## Original source\n" + bullets(m.sourceFiles) + "\nToo large to include: use read_file with the source/ prefix (for example source/" +
        (m.sourceFiles[0] ?? "<path>") + "), or ask the oracle.",
    );
  }
  return out.join("\n\n") + "\n";
}
