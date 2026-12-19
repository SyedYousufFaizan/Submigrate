import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latestRunId, listRuns, parseEvents, projectName, readEvents, readRunInfo, runExists } from "../src/runs";
import { sampleEvents, SAMPLE_RUN_ID } from "./sample-run";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "submigrate-tui-runs-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const jsonl = (lines: unknown[]): string => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n";

test("parseEvents reads good lines and counts the bad ones", () => {
  const good = sampleEvents().slice(0, 3);
  const text = jsonl([good[0], "{ not json", good[1], { v: 1, seq: 9, type: "nope" }, "", good[2]]);
  const { events, badLines } = parseEvents(text);
  expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
  expect(badLines).toBe(2);
});

test("readEvents reads runs/<id>/events.jsonl, and a missing file is an empty run", () => {
  mkdirSync(join(dir, SAMPLE_RUN_ID));
  expect(readEvents(dir, SAMPLE_RUN_ID)).toEqual({ events: [], badLines: 0 });
  const events = sampleEvents();
  writeFileSync(join(dir, SAMPLE_RUN_ID, "events.jsonl"), jsonl(events));
  const loaded = readEvents(dir, SAMPLE_RUN_ID);
  expect(loaded.events).toEqual(events);
  expect(loaded.badLines).toBe(0);
});

test("readRunInfo takes the header facts from run.json and survives a missing or broken file", () => {
  mkdirSync(join(dir, SAMPLE_RUN_ID));
  expect(readRunInfo(dir, SAMPLE_RUN_ID)).toEqual({ runId: SAMPLE_RUN_ID });
  writeFileSync(join(dir, SAMPLE_RUN_ID, "run.json"), "{ broken");
  expect(readRunInfo(dir, SAMPLE_RUN_ID)).toEqual({ runId: SAMPLE_RUN_ID });
  writeFileSync(
    join(dir, SAMPLE_RUN_ID, "run.json"),
    JSON.stringify({ input: { kind: "url", value: "https://github.com/acme/toy.py.git" }, sourceLanguage: "python", target: { language: "go" } }),
  );
  expect(readRunInfo(dir, SAMPLE_RUN_ID)).toEqual({ runId: SAMPLE_RUN_ID, project: "toy.py", sourceLanguage: "python", targetLanguage: "go" });
});

test("projectName gives the last path segment", () => {
  expect(projectName("https://github.com/jmespath/jmespath.py")).toBe("jmespath.py");
  expect(projectName("https://github.com/acme/toy.git")).toBe("toy");
  expect(projectName("/home/me/work/proj/")).toBe("proj");
  expect(projectName("C:\\src\\proj")).toBe("proj");
});

test("listRuns and latestRunId order run folders by last change, newest first", () => {
  expect(listRuns(join(dir, "missing"))).toEqual([]);
  expect(latestRunId(join(dir, "missing"))).toBeUndefined();
  for (const [name, mtime] of [["a-old", 1_000], ["z-new", 3_000], ["m-mid", 2_000]] as const) {
    mkdirSync(join(dir, name));
    const f = join(dir, name, "events.jsonl");
    writeFileSync(f, "");
    utimesSync(f, mtime, mtime);
  }
  writeFileSync(join(dir, "not-a-folder.txt"), "x");
  expect(listRuns(dir)).toEqual(["z-new", "m-mid", "a-old"]);
  expect(latestRunId(dir)).toBe("z-new");
  expect(runExists(dir, "m-mid")).toBe(true);
  expect(runExists(dir, "nope")).toBe(false);
  expect(runExists(dir, "not-a-folder.txt")).toBe(false);
});
