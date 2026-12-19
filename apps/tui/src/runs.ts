// Reads run folders from disk with node:fs only: no dependency on packages/core. Plain TS.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { RunEvent } from "@submigrate/schemas";
import type { RunInfo } from "./store";

export interface LoadedEvents {
  events: RunEvent[];
  /** Lines that were not valid events (broken JSON or not matching the schema). They are skipped. */
  badLines: number;
}

/** "https://github.com/jmespath/jmespath.py" → "jmespath.py"; "/home/me/proj/" → "proj". */
export function projectName(input: string): string {
  const trimmed = input.trim().replace(/[\\/]+$/, "").replace(/\.git$/, "");
  const last = trimmed.split(/[\\/]/).pop();
  return last && last !== "" ? last : input;
}

/** Parses the text of an events.jsonl: one RunEvent per line; blank lines are ignored, bad lines are counted. */
export function parseEvents(text: string): LoadedEvents {
  const events: RunEvent[] = [];
  let badLines = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      badLines++;
      continue;
    }
    const parsed = RunEvent.safeParse(json);
    if (parsed.success) events.push(parsed.data);
    else badLines++;
  }
  return { events, badLines };
}

export function runDir(runsDir: string, runId: string): string {
  return join(runsDir, runId);
}

/** Reads runs/<id>/events.jsonl. A missing file is an empty run, not an error. */
export function readEvents(runsDir: string, runId: string): LoadedEvents {
  const path = join(runDir(runsDir, runId), "events.jsonl");
  if (!existsSync(path)) return { events: [], badLines: 0 };
  return parseEvents(readFileSync(path, "utf8"));
}

/** What the header needs from runs/<id>/run.json. Tolerant: any missing or odd field is just left out. */
export function readRunInfo(runsDir: string, runId: string): RunInfo {
  const info: RunInfo = { runId };
  try {
    const raw: unknown = JSON.parse(readFileSync(join(runDir(runsDir, runId), "run.json"), "utf8"));
    if (typeof raw !== "object" || raw === null) return info;
    const r = raw as { input?: { value?: unknown }; sourceLanguage?: unknown; target?: { language?: unknown } };
    if (typeof r.input?.value === "string") info.project = projectName(r.input.value);
    if (typeof r.sourceLanguage === "string") info.sourceLanguage = r.sourceLanguage;
    if (typeof r.target?.language === "string") info.targetLanguage = r.target.language;
  } catch {
    // no run.json or not JSON: the header falls back to the run_started event
  }
  return info;
}

export function runExists(runsDir: string, runId: string): boolean {
  try {
    return statSync(runDir(runsDir, runId)).isDirectory();
  } catch {
    return false;
  }
}

function mtimeOf(dir: string): number {
  for (const name of ["events.jsonl", "run.json"]) {
    try {
      return statSync(join(dir, name)).mtimeMs;
    } catch {
      // try the next file
    }
  }
  try {
    return statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/** Run folders, newest first (by when their events or run.json last changed; ties broken by name, later names first). */
export function listRuns(runsDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(runsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, t: mtimeOf(join(runsDir, name)) }))
    .sort((a, b) => b.t - a.t || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    .map((x) => x.name);
}

export function latestRunId(runsDir: string): string | undefined {
  return listRuns(runsDir)[0];
}
