// Run folder + run.json (SPEC §7, §8.2).
import fs from "node:fs";
import path from "node:path";
import { RunState, RunSummary, emptyTotals, type ModuleState, type StageName, type StageStatus, type Totals } from "@submigrate/schemas";
import { ConfigError, workerLabel, type Config } from "./config";
import { EventBus } from "./events";

export interface RunOptions {
  input: string;
  to: string;
  framework?: string;
}

export interface Run {
  readonly id: string;
  readonly dir: string;
  readonly cfg: Config;
  state: RunState;
  events: EventBus;
  /** Absolute path inside the run folder. */
  path(...parts: string[]): string;
  save(): Promise<void>;
  setStage(stage: StageName, status: StageStatus, error?: string): Promise<void>;
  updateTotals(fn: (t: Totals) => void): Promise<void>;
  setModule(id: string, patch: Partial<ModuleState>): Promise<void>;
}

const GITHUB_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export function isGithubUrl(s: string): boolean {
  return GITHUB_URL.test(s.trim());
}

/** Slug from a repo URL or folder path: "jmespath.py" → "jmespath-py". */
export function slugFor(input: string): string {
  const s = input.trim();
  const m = GITHUB_URL.exec(s);
  const base = m ? m[2]! : path.basename(path.resolve(s));
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "repo";
}

function slugPart(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  const tmp = file + "." + process.pid + "." + Math.random().toString(36).slice(2) + ".tmp";
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.promises.rename(tmp, file);
}

async function readState(file: string): Promise<RunState> {
  const raw = JSON.parse(await fs.promises.readFile(file, "utf8")) as unknown;
  return RunState.parse(raw);
}

class RunImpl implements Run {
  readonly id: string;
  readonly dir: string;
  readonly cfg: Config;
  state: RunState;
  events: EventBus;
  private saving: Promise<unknown> = Promise.resolve();

  constructor(cfg: Config, dir: string, state: RunState, events: EventBus) {
    this.cfg = cfg;
    this.dir = dir;
    this.id = state.runId;
    this.state = state;
    this.events = events;
  }

  path(...parts: string[]): string {
    return path.join(this.dir, ...parts);
  }

  save(): Promise<void> {
    const job = this.saving.then(async () => {
      const valid = RunState.parse(this.state);
      await writeJsonAtomic(this.path("run.json"), valid);
    });
    this.saving = job.catch(() => undefined);
    return job;
  }

  async setStage(stage: StageName, status: StageStatus, error?: string): Promise<void> {
    const now = new Date();
    const prev = this.state.stages[stage];
    const next = { ...prev, status };
    if (status === "running") {
      next.startedAt = now.toISOString();
      delete next.finishedAt;
      delete next.error;
    } else if (status === "done" || status === "failed" || status === "skipped") {
      next.finishedAt = now.toISOString();
      if (error !== undefined) next.error = error;
      else delete next.error;
    } else {
      delete next.startedAt;
      delete next.finishedAt;
      delete next.error;
    }
    this.state.stages[stage] = next;
    await this.save();
    if (status === "running") {
      await this.events.emit({ type: "stage_started", payload: { stage } });
    } else if (status === "done" || status === "failed" || status === "skipped") {
      const started = next.startedAt ? Date.parse(next.startedAt) : now.getTime();
      const durationMs = Math.max(0, now.getTime() - (Number.isFinite(started) ? started : now.getTime()));
      await this.events.emit({
        type: "stage_finished",
        payload: error !== undefined ? { stage, status, durationMs, error } : { stage, status, durationMs },
      });
    }
  }

  async updateTotals(fn: (t: Totals) => void): Promise<void> {
    fn(this.state.totals);
    await this.save();
    await this.events.emit({ type: "totals", payload: structuredCloneJson(this.state.totals) });
  }

  async setModule(id: string, patch: Partial<ModuleState>): Promise<void> {
    const prev: ModuleState = this.state.modules[id] ?? { status: "pending", wave: 0, attempts: 0, escalations: 0 };
    this.state.modules[id] = { ...prev, ...patch };
    await this.save();
  }
}

function structuredCloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export async function createRun(cfg: Config, opts: RunOptions): Promise<Run> {
  const input = opts.input.trim();
  const to = opts.to.trim();
  if (!input) throw new ConfigError("input is required (a local folder or https://github.com/<owner>/<repo>)");
  if (!to) throw new ConfigError("target language is required (--to)");

  const kind: "url" | "path" = isGithubUrl(input) ? "url" : "path";
  let value = input;
  if (kind === "path") {
    if (/^[a-z]+:\/\//i.test(input)) throw new ConfigError("only https://github.com/<owner>/<repo> URLs are supported: " + input);
    value = path.resolve(input);
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(value);
    } catch {
      throw new ConfigError("input folder does not exist: " + value);
    }
    if (!st.isDirectory()) throw new ConfigError("input is not a folder: " + value);
  }

  const runsDir = path.resolve(cfg.runsDir);
  await fs.promises.mkdir(runsDir, { recursive: true });
  const baseId = slugFor(input) + "-" + slugPart(to) + "-" + stamp(new Date());
  // Reserve the folder atomically: a non-recursive mkdir fails with EEXIST if another process got there first.
  let runId = baseId;
  for (let n = 2; ; n++) {
    try {
      await fs.promises.mkdir(path.join(runsDir, runId));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n > 1000) throw e;
      runId = baseId + "-" + n;
    }
  }
  const dir = path.join(runsDir, runId);

  const pending = { status: "pending" as const };
  const target: RunState["target"] = opts.framework ? { language: to, framework: opts.framework } : { language: to };
  const state: RunState = {
    schemaVersion: 1,
    runId,
    createdAt: new Date().toISOString(),
    input: { kind, value, sourceDir: kind === "url" ? path.join(dir, "source") : value, headSha: "" },
    sourceLanguage: "unknown",
    target,
    workerLabel: workerLabel(cfg.worker),
    stages: { pack: { ...pending }, lift: { ...pending }, red: { ...pending }, lower: { ...pending }, verify: { ...pending } },
    modules: {},
    totals: emptyTotals(),
  };
  const events = await EventBus.open(path.join(dir, "events.jsonl"), runId);
  const run = new RunImpl(cfg, dir, state, events);
  await run.save();
  await events.emit({ type: "run_started", payload: { input: value, target: to, worker: state.workerLabel } });
  return run;
}

export async function openRun(cfg: Config, runId: string): Promise<Run> {
  if (!runId || runId.includes("/") || runId.includes("\\") || runId === "." || runId === "..") {
    throw new ConfigError("invalid run id: " + runId);
  }
  const dir = path.join(path.resolve(cfg.runsDir), runId);
  const file = path.join(dir, "run.json");
  if (!(await exists(file))) throw new ConfigError("run not found: " + runId);
  const state = await readState(file);
  const events = await EventBus.open(path.join(dir, "events.jsonl"), state.runId);
  return new RunImpl(cfg, dir, state, events);
}

/** Every run with a valid run.json, newest first. */
export async function listRuns(cfg: Config): Promise<RunSummary[]> {
  const runsDir = path.resolve(cfg.runsDir);
  let names: string[];
  try {
    names = await fs.promises.readdir(runsDir);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (name) => {
      try {
        const st = await readState(path.join(runsDir, name, "run.json"));
        return RunSummary.parse(st);
      } catch {
        return undefined;
      }
    }),
  );
  return found
    .filter((s): s is RunSummary => s !== undefined)
    .sort((a, b) => (a.createdAt === b.createdAt ? b.runId.localeCompare(a.runId) : a.createdAt < b.createdAt ? 1 : -1));
}

export async function latestRunId(cfg: Config): Promise<string | undefined> {
  return (await listRuns(cfg))[0]?.runId;
}
