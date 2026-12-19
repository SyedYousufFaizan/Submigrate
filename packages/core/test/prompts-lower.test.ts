import { expect, test } from "bun:test";
import {
  chatTask,
  escalationTask,
  fence,
  fileBlock,
  mismatchFixTask,
  oracleTask,
  tailText,
  workerSystem,
  workOrderText,
} from "../src/llm/prompts-lower";

test("workerSystem is the exact SPEC §14.5 text", () => {
  expect(workerSystem("python", "Go")).toBe(
    "You are a senior Go engineer on a migration team. You implement ONE module of a codebase that is being migrated from python to Go.\n" +
      "\n" +
      "Rules:\n" +
      "- Write idiomatic Go. Keep every public signature in your work order exactly as written.\n" +
      "- You may only write the files listed under \"You may write\". Never edit tests, manifests or shared type files.\n" +
      "- Use read_file to read dependency modules and the original source files.\n" +
      "- When you are unsure about behavior outside your file — callers, shared state, why an odd check exists, what a human test expects — call query_global_oracle. It can see the entire original repository, all its tests and its full git history. If your work order lists edge cases or git hazards, ask at least one question to confirm them before you finish.\n" +
      "- Write the complete file with write_file (no partial edits).\n" +
      "- Then reply with 1–3 sentences starting with \"DONE:\".\n" +
      "- Don't try to run builds. The orchestrator builds and tests after your turn and will send you any errors.\n",
  );
});

test("oracleTask and chatTask", () => {
  expect(oracleTask({ moduleId: "add", targetPath: "demo/add.go", targetLanguage: "go", question: "  Why is there a check at util.py:40? " })).toBe(
    "TASK: ORACLE QUESTION\n" +
      "A coder implementing module \"add\" (demo/add.go) in go asks:\n" +
      "Why is there a check at util.py:40?\n" +
      "Answer from the archive. Name the functions, files (file:line), tests or commits that prove your answer. If the archive doesn't contain the answer, say \"not in archive\". Max 200 words. No code longer than 15 lines.\n",
  );
  expect(oracleTask({ moduleId: "add", targetLanguage: "go", question: "q" })).toContain('module "add" in go asks');

  const history = Array.from({ length: 8 }, (_, i) => ({ question: "q" + i, answer: "a" + i }));
  const chat = chatTask({ question: "What changed in v2?", history });
  expect(chat.startsWith("TASK: CHAT\nA developer reviewing this migration asks:\nWhat changed in v2?\n")).toBe(true);
  expect(chat).toContain("Max 300 words.");
  expect(chat).not.toContain("Q: q1\n"); // only the last 6 pairs
  expect(chat).toContain("Q: q2\nA: a2\n");
  expect(chat).toContain("Q: q7\nA: a7\n");
  expect(chatTask({ question: "x" })).not.toContain("Earlier questions");
});

test("escalationTask", () => {
  const t = escalationTask({
    moduleId: "add",
    failureOutput: "--- FAIL: TestAddBasic\n",
    moduleSpec: { id: "add" },
    files: [{ path: "demo/add.go", content: "package demo" }],
    allowedPaths: ["demo/add.go", "demo/base.go"],
    testPath: "demo/add_test.go",
  });
  expect(t).toBe(
    "TASK: ESCALATION FIX\n" +
      "Module \"add\" still fails after 2 worker attempts.\n" +
      "Failure output:\n" +
      "--- FAIL: TestAddBasic\n" +
      "Blueprint entry:\n" +
      "{\n  \"id\": \"add\"\n}\n" +
      "Current files:\n" +
      "=== FILE: demo/add.go ===\npackage demo\n=== END FILE ===\n\n" +
      "Find the real cause using the whole archive. Return complete corrected files as FILE blocks.\n" +
      "You may change: demo/add.go, demo/base.go.\n" +
      "You may change demo/add_test.go ONLY if a test contradicts the original behavior in the archive. Then also output one line per change:\n" +
      "TEST_AMENDMENT: demo/add_test.go: <reason with file:line or test reference>\n",
  );
});

test("escalation failure output keeps the tail", () => {
  const long = "x".repeat(100_000) + "THE END";
  const cut = tailText(long);
  expect(cut.endsWith("THE END")).toBe(true);
  expect(cut.length).toBeLessThan(49_000);
  expect(cut.startsWith("[… output cut")).toBe(true);
  expect(tailText("short")).toBe("short");
});

test("mismatchFixTask uses at most 10 mismatches", () => {
  const ms = Array.from({ length: 12 }, (_, i) => ({ input: { n: i }, sourceOutput: i, targetOutput: -i, diff: ["$: " + i] }));
  const t = mismatchFixTask({ mismatches: ms, files: [{ path: "demo/add.go", content: "package demo\n" }], allowedPaths: ["demo/add.go"] });
  expect(t.startsWith("TASK: MISMATCH FIX\nThese vectors produce different results in the original and the migrated code:\n")).toBe(true);
  expect(t).toContain('"source output": 9');
  expect(t).not.toContain('"source output": 10');
  expect(t).toContain("The original is the ground truth.\nCurrent files:\n=== FILE: demo/add.go ===\npackage demo\n=== END FILE ===\n");
  expect(t.endsWith("You may change: demo/add.go.\nChange an oracle file only if you can show it is the oracle that's wrong.\n")).toBe(true);
});

test("fileBlock and fence", () => {
  expect(fileBlock("a/b.go", "x")).toBe("=== FILE: a/b.go ===\nx\n=== END FILE ===\n");
  expect(fileBlock("a/b.go", "x\n")).toBe("=== FILE: a/b.go ===\nx\n=== END FILE ===\n");
  expect(fence("a ``` b")).toBe("````\na ``` b\n````");
});

const mod = {
  id: "add",
  title: "Addition",
  targetPath: "demo/add.go",
  testPath: "demo/add_test.go",
  sourceFiles: ["lib/util.py"],
  publicSignatures: ["func Add(a, b int) int"],
  behavioralRules: ["Add is commutative"],
  edgeCasesFromHumanTests: ["Add(-1, 1) == 0"],
  gitHistoryHazards: ["abc123: overflow"],
  untestedDarkBehaviors: ["empty sum is 0"],
};
const base = {
  module: mod,
  wave: 2,
  allowedWritePaths: ["demo/add.go"],
  globalTypes: [{ name: "Result", targetPath: "demo/types.go", definition: "type Result struct{}" }],
  crossLanguageShiftNotes: ["ints differ"],
  dependencies: [{ id: "base", targetPath: "demo/base.go", publicSignatures: ["func Base() int"] }],
  stub: "package demo\n",
};

test("workOrderText has every SPEC §14.6 section in order", () => {
  const text = workOrderText({ ...base, testFile: "package demo\n", sources: [{ path: "lib/util.py", content: "def add(): pass\n" }] });
  const headings = [...text.matchAll(/^#{1,2} .*$/gm)].map((m) => m[0]);
  expect(headings).toEqual([
    "# Work order: module add — Addition (wave 2)",
    "## Goal",
    "## You may write",
    "## Public API (locked — keep exactly)",
    "## Shared types (locked)",
    "## Behavior rules",
    "## Edge cases from human tests",
    "## Git history hazards",
    "## Untested behaviors to preserve",
    "## Cross-language notes",
    "## Dependencies (already implemented — read them with read_file)",
    "## Current stub",
    "## Tests you must pass (read-only)",
    "## Original source",
  ]);
  expect(text).toContain("Implement demo/add.go so the tests in demo/add_test.go pass and behavior matches the original lib/util.py.");
  expect(text).toContain("## You may write\n- demo/add.go\n");
  expect(text).toContain("- base: demo/base.go — func Base() int\n");
  expect(text).toMatchSnapshot();
});

test("workOrderText without sources / tests, and empty lists", () => {
  const t = workOrderText({
    ...base,
    module: { ...mod, behavioralRules: [], sourceFiles: ["lib/util.py", "lib/b.py"] },
    dependencies: [],
    testNames: ["TestAddBasic", "TestAddNeg"],
  });
  expect(t).toContain("## Behavior rules\n(none)\n");
  expect(t).toContain("## Dependencies (already implemented — read them with read_file)\n(none)\n");
  expect(t).toContain("demo/add_test.go is too large to include. Read it with read_file. Its tests:\n- TestAddBasic\n- TestAddNeg\n");
  expect(t).toContain("## Original source\n- lib/util.py\n- lib/b.py\nToo large to include: use read_file with the source/ prefix (for example source/lib/util.py), or ask the oracle.");
});
