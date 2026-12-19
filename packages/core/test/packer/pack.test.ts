import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../../src/config";
import { END_MARKER, pack, packRepository, RepoTooLargeError } from "../../src/packer/pack";
import { createRun } from "../../src/run";
import { makeTinyRepo, tempDir } from "./helpers";

const budgets = { totalTokens: 60_000, historyTokens: 10_000 };

test("packRepository is deterministic and byte-exact", async () => {
  const repo = makeTinyRepo();
  const cfg = loadConfig({});
  const outA = tempDir("pack-a-");
  const outB = tempDir("pack-b-");
  const a = await packRepository({ cfg, input: { kind: "path", value: repo }, target: "go", sourceDir: repo, outDir: outA, budgets });
  const b = await packRepository({ cfg, input: { kind: "path", value: repo }, target: "go", sourceDir: repo, outDir: outB, budgets });
  expect(a.manifest.prefixSha256).toBe(b.manifest.prefixSha256);
  expect(a.manifest.cacheKey).toBe(b.manifest.cacheKey);
  expect(a.manifest.cacheKey).toBe("submigrate-" + a.slug + "-go-" + a.manifest.prefixSha256.slice(0, 12));
  const prefix = fs.readFileSync(a.prefixPath, "utf8");
  expect(fs.readFileSync(b.prefixPath, "utf8")).toBe(prefix);
  expect(Buffer.byteLength(prefix)).toBe(a.manifest.bytes);
  expect(a.manifest.estTokens).toBe(Math.ceil(a.manifest.bytes / 3.6));
  expect(JSON.parse(fs.readFileSync(path.join(outA, "manifest.json"), "utf8"))).toEqual(a.manifest);

  // header + end marker
  expect(prefix.startsWith("SUBMIGRATE ARCHIVE v1 · repo: " + a.slug + " @ " + a.headSha + " · target: go\n\n=== SECTION 1: ")).toBe(true);
  expect(prefix.endsWith("\n" + END_MARKER + "\n")).toBe(true);
  expect(prefix.endsWith("=== END OF IMMUTABLE REPOSITORY ARCHIVE ===\n")).toBe(true);
  expect(prefix).not.toContain("\r");
  expect(prefix).not.toContain(repo); // no absolute paths

  // section order 1-2-3-4
  const i1 = prefix.indexOf("=== SECTION 1: HUMAN TEST SUITE (BEHAVIORAL INTENT & PRODUCTION EDGE CASES) ===\n");
  const i2 = prefix.indexOf("=== SECTION 2: COMPLETE ORIGINAL SOURCE REPOSITORY ===\n");
  const i3 = prefix.indexOf("=== SECTION 3: GIT COMMIT HISTORY (git log -p, newest first; 2 of 2 commits) ===\n");
  const i4 = prefix.indexOf("=== SECTION 4: TARGET LANGUAGE & FRAMEWORK REFERENCE PACK (go) ===\n");
  const iEnd = prefix.indexOf(END_MARKER);
  expect(i1).toBeGreaterThan(0);
  expect(i1).toBeLessThan(i2);
  expect(i2).toBeLessThan(i3);
  expect(i3).toBeLessThan(i4);
  expect(i4).toBeLessThan(iEnd);
  expect(a.manifest.sections.map((s) => s.id)).toEqual([1, 2, 3, 4]);

  // tests in section 1, source in section 2 (sorted, framed)
  const testBlock = "--- FILE: tests/test_calc.py (9 lines) ---\n";
  expect(prefix.indexOf(testBlock)).toBeGreaterThan(i1);
  expect(prefix.indexOf(testBlock)).toBeLessThan(i2);
  const s2 = prefix.slice(i2, i3);
  expect(s2.indexOf("--- FILE: README.md (1 lines) ---\n# calc\n--- END FILE ---\n")).toBeGreaterThan(0);
  expect(s2.indexOf("--- FILE: README.md")).toBeLessThan(s2.indexOf("--- FILE: calc.py"));
  expect(s2).not.toContain("poetry.lock");
  expect(a.manifest.skipped).toContainEqual({ path: "poetry.lock", reason: "lockfile" });
  expect(a.manifest.files.filter((f) => f.section === 1).map((f) => f.path)).toEqual(["tests/test_calc.py"]);

  // history newest first
  const s3 = prefix.slice(i3, i4);
  expect(s3.indexOf("second commit")).toBeGreaterThan(0);
  expect(s3.indexOf("second commit")).toBeLessThan(s3.indexOf("first commit"));
  expect(a.manifest.git.commitsIncluded).toBe(2);
  expect(a.manifest.git.newestIncluded).toBe(a.headSha);

  // budget respected
  expect(a.manifest.estTokens).toBeLessThanOrEqual(budgets.totalTokens);
  expect(a.manifest.overBudget).toBe(false);
  expect(a.sourceLanguage).toBe("python");
});

test("tests + source over budget → repo too large for v1", async () => {
  const repo = makeTinyRepo();
  const cfg = loadConfig({});
  const p = packRepository({ cfg, input: { kind: "path", value: repo }, target: "go", sourceDir: repo, outDir: tempDir("pack-big-"), budgets: { totalTokens: 50 } });
  await expect(p).rejects.toThrow(RepoTooLargeError);
  await expect(p).rejects.toThrow("repo too large for v1");
});

test("pack(run) writes pack/ files, updates run.json and emits context_packed", async () => {
  const repo = makeTinyRepo();
  const cfg = loadConfig({ SUBMIGRATE_RUNS_DIR: tempDir("runs-"), SUBMIGRATE_BUDGET_TOKENS: "60000", SUBMIGRATE_HISTORY_TOKENS: "10000" });
  const run = await createRun(cfg, { input: repo, to: "go" });
  const m = await pack(run);
  expect(fs.existsSync(run.path("pack", "prefix.txt"))).toBe(true);
  expect(fs.existsSync(run.path("pack", "manifest.json"))).toBe(true);
  expect(run.state.stages.pack.status).toBe("done");
  expect(run.state.cacheKey).toBe(m.cacheKey);
  expect(run.state.input.headSha).toMatch(/^[0-9a-f]{40}$/);
  expect(run.state.sourceLanguage).toBe("python");
  const saved = JSON.parse(fs.readFileSync(run.path("run.json"), "utf8"));
  expect(saved.cacheKey).toBe(m.cacheKey);
  const events = await run.events.readAll();
  const packed = events.find((e) => e.type === "context_packed");
  expect(packed?.type === "context_packed" && packed.payload.cacheKey).toBe(m.cacheKey);
  expect(events.some((e) => e.type === "stage_finished" && e.payload.stage === "pack" && e.payload.status === "done")).toBe(true);
});
