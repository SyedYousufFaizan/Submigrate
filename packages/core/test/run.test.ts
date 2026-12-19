import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { RunState } from "@submigrate/schemas";
import { ConfigError, loadConfig } from "../src/config";
import { createRun, isGithubUrl, latestRunId, listRuns, openRun, slugFor } from "../src/run";

const base = "/private/tmp/claude-501/s/117007315666/scratchpad/A1/run-" + Date.now();
const runsDir = path.join(base, "runs");
const repo = path.join(base, "my.repo_x");

function cfg() {
  const c = loadConfig({ SUBMIGRATE_WORKER: "savant-low" });
  c.runsDir = runsDir;
  return c;
}

afterAll(async () => {
  await fs.promises.rm(base, { recursive: true, force: true });
});

test("slugFor and isGithubUrl", () => {
  expect(slugFor("https://github.com/jmespath/jmespath.py")).toBe("jmespath-py");
  expect(slugFor("https://github.com/jmespath/jmespath.py.git")).toBe("jmespath-py");
  expect(slugFor("/some/where/Foo_Bar")).toBe("foo-bar");
  expect(isGithubUrl("https://github.com/a/b")).toBe(true);
  expect(isGithubUrl("https://github.com/a/b.git")).toBe(true);
  expect(isGithubUrl("http://github.com/a/b")).toBe(false);
  expect(isGithubUrl("https://gitlab.com/a/b")).toBe(false);
  expect(isGithubUrl("https://github.com/a")).toBe(false);
});

test("createRun on a local folder writes a valid run.json and run_started", async () => {
  await fs.promises.mkdir(repo, { recursive: true });
  const run = await createRun(cfg(), { input: repo, to: "go" });
  expect(run.id).toMatch(/^my-repo-x-go-\d{8}-\d{6}$/);
  expect(run.dir).toBe(path.join(runsDir, run.id));
  const st = RunState.parse(JSON.parse(await fs.promises.readFile(run.path("run.json"), "utf8")));
  expect(st.input).toEqual({ kind: "path", value: repo, sourceDir: repo, headSha: "" });
  expect(st.sourceLanguage).toBe("unknown");
  expect(st.workerLabel).toBe("savant-low");
  expect(Object.values(st.stages).every((s) => s.status === "pending")).toBe(true);
  expect(st.modules).toEqual({});
  expect(st.totals.savant.calls).toBe(0);
  const evs = await run.events.readAll();
  expect(evs.length).toBe(1);
  expect(evs[0]!.type).toBe("run_started");
  expect(evs[0]!.payload).toEqual({ input: repo, target: "go", worker: "savant-low" });

  // second run in the same second gets a -2 suffix (or a new timestamp)
  const run2 = await createRun(cfg(), { input: repo, to: "go", framework: "std" });
  expect(run2.id).not.toBe(run.id);
  expect(run2.state.target).toEqual({ language: "go", framework: "std" });
});

test("createRun with a URL uses <runDir>/source", async () => {
  const run = await createRun(cfg(), { input: "https://github.com/jmespath/jmespath.py", to: "rust" });
  expect(run.id).toMatch(/^jmespath-py-rust-\d{8}-\d{6}(-\d+)?$/);
  expect(run.state.input.kind).toBe("url");
  expect(run.state.input.sourceDir).toBe(path.join(run.dir, "source"));
});

test("createRun rejects missing folders, files and non-github URLs", async () => {
  await expect(createRun(cfg(), { input: path.join(base, "nope"), to: "go" })).rejects.toThrow(ConfigError);
  const f = path.join(base, "file.txt");
  await fs.promises.writeFile(f, "x");
  await expect(createRun(cfg(), { input: f, to: "go" })).rejects.toThrow(ConfigError);
  await expect(createRun(cfg(), { input: "https://gitlab.com/a/b", to: "go" })).rejects.toThrow(ConfigError);
});

test("setStage, setModule, updateTotals persist and emit events; openRun reloads", async () => {
  const run = await createRun(cfg(), { input: repo, to: "go" });
  await run.setStage("pack", "running");
  expect(run.state.stages.pack.startedAt).toBeDefined();
  await run.setStage("pack", "done");
  await run.setStage("lift", "running");
  await run.setStage("lift", "failed", "boom");
  await run.setModule("lexer", { status: "coding", wave: 1 });
  await run.setModule("lexer", { attempts: 2 });
  await run.updateTotals((t) => {
    t.savant.calls += 1;
    t.savant.costUsd += 0.25;
  });

  const evs = await run.events.readAll();
  expect(evs.map((e) => e.type)).toEqual(["run_started", "stage_started", "stage_finished", "stage_started", "stage_finished", "totals"]);
  expect(evs.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  const fin = evs[4]!;
  if (fin.type !== "stage_finished") throw new Error("expected stage_finished");
  expect(fin.payload.status).toBe("failed");
  expect(fin.payload.error).toBe("boom");
  expect(fin.payload.durationMs).toBeGreaterThanOrEqual(0);

  const again = await openRun(cfg(), run.id);
  expect(again.state.stages.pack.status).toBe("done");
  expect(again.state.stages.pack.finishedAt).toBeDefined();
  expect(again.state.stages.lift).toMatchObject({ status: "failed", error: "boom" });
  expect(again.state.modules.lexer).toEqual({ status: "coding", wave: 1, attempts: 2, escalations: 0 });
  expect(again.state.totals.savant.calls).toBe(1);
  const e7 = await again.events.emit({ type: "log", payload: { level: "info", message: "after reopen" } });
  expect(e7.seq).toBe(7);
});

test("save is atomic: no .tmp left, invalid state is refused", async () => {
  const run = await createRun(cfg(), { input: repo, to: "go" });
  await Promise.all([run.save(), run.save(), run.save()]);
  expect(fs.existsSync(run.path("run.json.tmp"))).toBe(false);
  const before = await fs.promises.readFile(run.path("run.json"), "utf8");
  (run.state as unknown as { schemaVersion: number }).schemaVersion = 2;
  await expect(run.save()).rejects.toThrow();
  expect(await fs.promises.readFile(run.path("run.json"), "utf8")).toBe(before);
});

test("listRuns newest first, skips invalid folders; latestRunId; openRun errors", async () => {
  await fs.promises.mkdir(path.join(runsDir, "junk"), { recursive: true });
  await fs.promises.writeFile(path.join(runsDir, "junk", "run.json"), "{bad");
  await fs.promises.mkdir(path.join(runsDir, "empty"), { recursive: true });
  const list = await listRuns(cfg());
  expect(list.length).toBeGreaterThanOrEqual(5);
  expect(list.some((r) => r.runId === "junk" || r.runId === "empty")).toBe(false);
  for (let i = 1; i < list.length; i++) expect(list[i - 1]!.createdAt >= list[i]!.createdAt).toBe(true);
  expect(await latestRunId(cfg())).toBe(list[0]!.runId);
  await expect(openRun(cfg(), "nope")).rejects.toThrow(ConfigError);
  await expect(openRun(cfg(), "../x")).rejects.toThrow(ConfigError);
  const empty = loadConfig({ SUBMIGRATE_WORKER: "savant-low" });
  empty.runsDir = path.join(base, "no-runs-here");
  expect(await listRuns(empty)).toEqual([]);
  expect(await latestRunId(empty)).toBeUndefined();
});

test("concurrent createRun calls get distinct run ids", async () => {
  const { loadConfig } = await import("../src/config");
  const { createRun } = await import("../src/run");
  const os = await import("node:os");
  const fsm = await import("node:fs");
  const pathm = await import("node:path");
  const runsDir = fsm.mkdtempSync(pathm.join(os.tmpdir(), "sm-runs-"));
  const src = fsm.mkdtempSync(pathm.join(os.tmpdir(), "sm-src-"));
  const cfg = loadConfig({ SUBMIGRATE_RUNS_DIR: runsDir });
  const runs = await Promise.all([1, 2, 3, 4].map(() => createRun(cfg, { input: src, to: "go" })));
  expect(new Set(runs.map((r) => r.id)).size).toBe(4);
  fsm.rmSync(runsDir, { recursive: true, force: true });
  fsm.rmSync(src, { recursive: true, force: true });
});
