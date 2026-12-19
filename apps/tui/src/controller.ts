// The app's brain: owns the open run and what is happening to it. Plain TS (no OpenTUI, no React): the screen only
// reads the store and calls dispatch().
//
// Modes of the open run (TUI_PLAN §4.2):
//   idle      a run is open (or none) and nothing is running it
//   replay    its recorded events are being played back
//   live      this process runs its stages; events arrive through run.events
//   attached  another process runs it; the events are followed from events.jsonl
// Every path ends in store.feed(event), so the screen cannot tell them apart.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ConfigError, parseWorker, requireSubqKey, workerLabel, type Config } from "@submigrate/core/config";
import { tailEvents } from "@submigrate/core/events-tail";
import { copyRunFolder } from "@submigrate/core/export";
import { planStages, runStages, type StageRunOpts, type StageRunResult } from "@submigrate/core/pipeline/orchestrate";
import { createRun, isGithubUrl, listRuns, openRun, type Run } from "@submigrate/core/run";
import { redactError } from "@submigrate/core/util/redact";
import { STAGES, type RunState, type StageName, type WorkerSpec } from "@submigrate/schemas";
import { formatUsd } from "@submigrate/schemas/view";
import { helpLines, parseCommand, type Command } from "./commands";
import { costDialog, needsCostGuard, spendToday } from "./cost-guard";
import { statusReport } from "./model";
import { Replayer, type Clock, type ReplayControls } from "./replay";
import { readEvents, readRunInfo, runExists } from "./runs";
import { TuiStore, type DialogState, type Focus, type ReplaySpeed, type SessionMode } from "./store";
import type { Tone } from "./text";

/** A run counts as driven by another process when a stage is "running" in run.json and events.jsonl changed this recently. */
export const ACTIVE_WINDOW_MS = 60_000;
/** How long quitting waits for a running stage to stop (so that it is marked failed and resume can continue it). */
export const SHUTDOWN_WAIT_MS = 10_000;

/** The renderer's suspend/resume: the terminal is handed to the editor and taken back. */
export interface TerminalHandoff {
  suspend(): Promise<void>;
  resume(): Promise<void>;
}

export interface Editor {
  /** An editor is configured ($EDITOR or $VISUAL). */
  available(): boolean;
  /** Opens the file and resolves when the editor exits. Runs with the terminal's stdio. */
  open(file: string): Promise<void>;
}

/** The review pause's editor: $EDITOR (or $VISUAL) with stdio inherited, like the CLI's `lift --review`. */
export function envEditor(env: Record<string, string | undefined> = process.env): Editor {
  const command = (): string[] => (env.EDITOR ?? env.VISUAL ?? "").split(/\s+/).filter(Boolean);
  return {
    available: () => command().length > 0,
    open: (file) => {
      const [cmd, ...args] = command();
      if (!cmd) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const p = spawn(cmd, [...args, file], { stdio: "inherit" });
        p.on("error", () => resolve());
        p.on("exit", () => resolve());
      });
    },
  };
}

export interface ControllerDeps {
  config: Config;
  /** Passed to every stage (tests give a fake Savant). */
  fetch?: typeof fetch;
  /** Milliseconds since the epoch (tests move time by hand). */
  now?: () => number;
  editor?: Editor;
  terminal?: TerminalHandoff;
  /** Asks a yes/no question. Default: the dialog drawn by the screen, answered with answerDialog(). */
  confirm?: (d: Omit<DialogState, "id">) => Promise<boolean>;
  /** How often the open run's events.jsonl is looked at for lines written by another process (default 500). */
  tailPollMs?: number;
  replayClock?: Clock;
  /** The app should leave (the controller never exits the process itself). */
  quit?: () => void;
  /** Focus the input starts with (default "input"). */
  focus?: Focus;
}

interface Running {
  label: string;
  runId: string;
  abort: AbortController;
  cancelling: boolean;
  /** The review pause opened the editor and it came back: continue the run afterwards. */
  reviewEdited: boolean;
  promise: Promise<StageRunResult>;
}

interface StartSpec {
  label: string;
  opts: Pick<StageRunOpts, "from" | "to" | "force" | "review" | "finish" | "concurrency" | "looseErrors" | "regenerateOracles">;
  /** The user already agreed to the cost (the continuation after a review pause). */
  confirmed?: boolean;
}

/** Reads the CLI-speak of a core message as TUI commands ("submigrate resume <id>" → "/resume"). */
export function tuiWords(text: string): string {
  return text
    .replace(/submigrate resume [\w.-]+/g, "/resume")
    .replace(/run: submigrate (lift|red|lower|verify) [\w.-]+/g, "run: /$1")
    .replace(/use --force to redo them/g, "add --force to redo them, e.g. /lift --force");
}

export class Controller {
  readonly store: TuiStore;
  private readonly deps: ControllerDeps;
  private readonly now: () => number;
  private runIdValue: string | undefined;
  /** Bumped whenever the open run changes; late callbacks from the old one compare it and stop. */
  private epoch = 0;
  private tail: { abort: AbortController; done: Promise<void> } | undefined;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private replayer: Replayer | undefined;
  private runningState: Running | undefined;
  /** Set from the start of a command that will run stages until it has ended (covers the cost question). */
  private busy: string | undefined;
  private dialog: { resolve: (yes: boolean) => void } | undefined;
  private quitting = false;
  private lastExternalEventAt: number | undefined;
  private readonly workerOverrides = new Map<string, WorkerSpec>();
  private terminal: TerminalHandoff | undefined;

  constructor(deps: ControllerDeps, store?: TuiStore) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.terminal = deps.terminal;
    this.store = store ?? new TuiStore({ focus: deps.focus ?? "input" });
  }

  setTerminal(t: TerminalHandoff | undefined): void {
    this.terminal = t;
  }

  get runId(): string | undefined {
    return this.runIdValue;
  }

  get runsDir(): string {
    return path.resolve(this.deps.config.runsDir);
  }

  get mode(): SessionMode {
    return this.store.getSnapshot().session.mode;
  }

  /** A stage is running in this process. */
  isRunning(): boolean {
    return this.runningState !== undefined;
  }

  /** A stage is running, or a command is about to start one, or a question waits for its answer (what Ctrl-C stops first). */
  isBusy(): boolean {
    return this.runningState !== undefined || this.busy !== undefined || this.dialog !== undefined;
  }

  hasDialog(): boolean {
    return this.dialog !== undefined;
  }

  /** What space and 1-4 control while a replay plays. */
  replayControls(): ReplayControls | undefined {
    return this.replayer;
  }

  // ───────────────────────── messages ─────────────────────────

  say(text: string, tone: Tone = "text"): void {
    this.store.note(tuiWords(text), tone);
  }

  sayMany(lines: readonly string[], tone: Tone = "text"): void {
    this.store.notes(lines.map(tuiWords), tone);
  }

  warn(text: string): void {
    this.say(text, "warn");
  }

  fail(err: unknown): void {
    this.say("error: " + redactError(err), "err");
  }

  /** Lines that were written with console.log and the like while the app runs. */
  log(level: "info" | "warn" | "error", text: string): void {
    this.store.note(text, level === "error" ? "err" : level === "warn" ? "warn" : "dim");
  }

  // ───────────────────────── commands ─────────────────────────

  /** Runs one line from the input bar. Resolves when the command is over (for a stage command: when the stage has ended). */
  async dispatch(line: string): Promise<void> {
    const parsed = parseCommand(line);
    if (!parsed.ok) {
      this.store.note("› " + line.trim(), "dim");
      this.say(parsed.error, "err");
      return;
    }
    const c = parsed.command;
    if (c.kind === "empty") return;
    this.store.note("› " + line.trim(), "dim");
    try {
      await this.run(c);
    } catch (e) {
      this.fail(e);
    }
  }

  private async run(c: Command): Promise<void> {
    switch (c.kind) {
      case "empty":
        return;
      case "migrate":
        return this.migrate(c);
      case "open":
        await this.openRun(c.runId);
        return;
      case "runs":
        return this.listRunsInFeed();
      case "resume":
        await this.startStages({ label: "resume", opts: { finish: true, ...(c.review ? { review: true } : {}) } });
        return;
      case "stage":
        await this.startStages(stageSpec(c));
        return;
      case "cancel":
        this.cancel();
        return;
      case "status":
        this.sayMany(statusReport(this.store.getSnapshot()));
        return;
      case "replay":
        await this.replay(c.speed);
        return;
      case "export":
        return this.exportRun(c.dir);
      case "diff":
        this.say("/diff comes in T5 (detail views)", "dim");
        return;
      case "file":
        this.say("/file comes in T5 (detail views)", "dim");
        return;
      case "help":
        this.sayMany(helpLines(c.topic));
        return;
      case "quit":
        this.deps.quit?.();
        return;
      case "chat":
        this.say("chat with Savant arrives in T4; for now type /help for the commands", "dim");
        return;
    }
  }

  // ───────────────────────── opening runs ─────────────────────────

  /** The newest run that has not finished all its stages, if any. */
  async latestUnfinishedRunId(): Promise<string | undefined> {
    const runs = await listRuns(this.deps.config);
    return runs.find((r) => STAGES.some((s) => r.stages[s].status !== "done"))?.runId;
  }

  /**
   * Opens a run: its history goes into the store at once, then new events are followed from events.jsonl (so another
   * process that drives the run shows up live). Returns false, with a message in the feed, when it cannot.
   */
  async openRun(id: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
    if (this.busy !== undefined) {
      this.warn("a stage is running here (" + (this.runningState?.label ?? this.busy) + "): /cancel it before opening another run");
      return false;
    }
    if (id === "" || id.includes("/") || id.includes("\\") || id === "." || id === "..") {
      this.say("not a run id: " + JSON.stringify(id) + " (/runs lists them)", "err");
      return false;
    }
    if (!runExists(this.runsDir, id)) {
      this.say('no run "' + id + '" in ' + this.runsDir + " (/runs lists them)", "err");
      return false;
    }
    await this.detach();
    const epoch = ++this.epoch;
    const loaded = readEvents(this.runsDir, id);
    this.store.reset(readRunInfo(this.runsDir, id));
    this.store.setSkipped(loaded.badLines);
    this.store.feedMany(loaded.events);
    this.store.setReplay({ active: false, position: loaded.events.length, total: loaded.events.length, done: true });
    this.runIdValue = id;
    if (!opts.quiet) this.say("opened " + id + " · " + loaded.events.length + " events", "dim");
    this.attach(this.store.getSnapshot().view.lastSeq, epoch);
    this.refreshMode();
    return true;
  }

  /** Shows the start screen's welcome lines: what to type, and the newest runs. */
  welcome(latestRunId?: string): void {
    const lines = ["start a migration:  /migrate <repo> --to <lang>   (a local folder or https://github.com/<owner>/<repo>)", "earlier runs:       /runs, then /open <runId>      all commands: /help"];
    if (latestRunId !== undefined) lines.push("newest run:         " + latestRunId + "   (/open " + latestRunId + ")");
    this.sayMany(lines, "dim");
  }

  private async listRunsInFeed(): Promise<void> {
    const runs = await listRuns(this.deps.config);
    if (runs.length === 0) {
      this.say("no runs in " + this.runsDir + " yet: /migrate <repo> --to <lang> starts one", "dim");
      return;
    }
    const shown = runs.slice(0, 20);
    const lines = shown.map((r) => {
      const failed = STAGES.find((s) => r.stages[s].status === "failed");
      const running = STAGES.find((s) => r.stages[s].status === "running");
      const status = failed ? "failed at " + failed : running ? "running " + running : STAGES.every((s) => r.stages[s].status === "done") ? "done" : "stopped before " + (STAGES.find((s) => r.stages[s].status !== "done") ?? "pack");
      return (r.runId === this.runIdValue ? "▸ " : "  ") + r.runId + " · " + r.target.language + " · " + status + " · " + formatUsd(r.totals.savant.costUsd);
    });
    this.sayMany([runs.length + " run" + (runs.length === 1 ? "" : "s") + ", newest first" + (runs.length > shown.length ? " (showing " + shown.length + ")" : "") + ":", ...lines]);
  }

  // ───────────────────────── following another process ─────────────────────────

  private attach(afterSeq: number, epoch: number): void {
    const id = this.runIdValue;
    if (id === undefined || this.quitting) return;
    const abort = new AbortController();
    const file = path.join(this.runsDir, id, "events.jsonl");
    const done = (async () => {
      try {
        for await (const e of tailEvents(file, { afterSeq, pollMs: this.deps.tailPollMs ?? 500, signal: abort.signal })) {
          if (this.epoch !== epoch || abort.signal.aborted) break;
          this.lastExternalEventAt = this.now();
          this.store.feed(e);
          this.refreshMode();
        }
      } catch (e) {
        if (this.epoch === epoch && !abort.signal.aborted) this.warn("lost track of " + id + "/events.jsonl: " + redactError(e));
      }
    })();
    this.tail = { abort, done };
    this.refreshTimer = setInterval(() => {
      if (this.epoch === epoch) this.refreshMode();
    }, 2000);
    (this.refreshTimer as { unref?: () => void }).unref?.();
  }

  /** Stops following events.jsonl and any replay. */
  private async detach(): Promise<void> {
    this.epoch++;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.replayer?.stop();
    this.replayer = undefined;
    const t = this.tail;
    this.tail = undefined;
    t?.abort.abort();
    await t?.done;
    this.lastExternalEventAt = undefined;
  }

  /** Whether another process is running the open run: a stage is "running" in run.json and events.jsonl changed in the last 60 s. */
  drivenElsewhere(runId: string | undefined = this.runIdValue): boolean {
    if (runId === undefined || this.runningState?.runId === runId) return false;
    const fresh = this.lastExternalEventAt !== undefined && this.now() - this.lastExternalEventAt < ACTIVE_WINDOW_MS;
    const view = this.store.getSnapshot().view;
    if (fresh && STAGES.some((s) => view.stages[s].status === "running")) return true; // attached to an active run
    try {
      const dir = path.join(this.runsDir, runId);
      const state = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8")) as { stages?: Record<string, { status?: string } | undefined> };
      if (!STAGES.some((s) => state.stages?.[s]?.status === "running")) return false;
      return this.now() - fs.statSync(path.join(dir, "events.jsonl")).mtimeMs < ACTIVE_WINDOW_MS;
    } catch {
      return false;
    }
  }

  private refreshMode(): void {
    const replaying = this.replayer !== undefined && !this.store.getSnapshot().ui.replay.done;
    const run = this.runningState;
    const mode: SessionMode = replaying ? "replay" : run ? "live" : this.runIdValue !== undefined && this.drivenElsewhere() ? "attached" : "idle";
    this.store.setSession({ mode, running: run?.label ?? null, cancelling: run?.cancelling ?? false });
  }

  // ───────────────────────── replay ─────────────────────────

  async replay(speed?: ReplaySpeed): Promise<void> {
    const id = this.runIdValue;
    if (id === undefined) return this.warn("no run open to replay: /open <runId> first");
    if (this.busy !== undefined) return this.warn("a stage is running here: /cancel it before a replay");
    await this.detach();
    const epoch = ++this.epoch;
    const loaded = readEvents(this.runsDir, id);
    this.store.reset(readRunInfo(this.runsDir, id));
    this.store.setSkipped(loaded.badLines);
    const replayer = new Replayer(this.store, loaded.events, { speed: speed ?? 5, ...(this.deps.replayClock ? { clock: this.deps.replayClock } : {}) });
    this.replayer = replayer;
    this.say("replaying " + loaded.events.length + " events of " + id + (speed === "instant" ? " at once" : " at " + (speed ?? 5) + "×") + " · Tab to the feed, then space pauses and 1-4 change the speed", "dim");
    replayer.start();
    this.refreshMode();
    void replayer.done.then(() => {
      if (this.epoch !== epoch || this.replayer !== replayer) return;
      // The replay is over (or was stopped): go back to following the run.
      this.replayer = undefined;
      this.attach(this.store.getSnapshot().view.lastSeq, epoch);
      this.refreshMode();
    });
  }

  // ───────────────────────── export ─────────────────────────

  private exportRun(dir: string): void {
    const id = this.runIdValue;
    if (id === undefined) return this.warn("no run open to export: /open <runId> first");
    const out = path.resolve(dir);
    if (fs.existsSync(out) && fs.readdirSync(out).length > 0) return this.say("/export needs an empty or new folder: " + out, "err");
    const n = copyRunFolder(path.join(this.runsDir, id), out);
    this.say("exported " + n + " files to " + out + " (without pack/prefix.txt and source/)", "ok");
  }

  // ───────────────────────── running stages ─────────────────────────

  private cfgFor(runId: string | undefined): Config {
    const w = runId !== undefined ? this.workerOverrides.get(runId) : undefined;
    if (!w) return this.deps.config;
    // A layer over the shared config: only the worker differs, and the (hidden) API keys stay reachable.
    const c = Object.create(this.deps.config) as Config;
    c.worker = w;
    return c;
  }

  /** Why stages cannot start now, or undefined when they can. */
  private startBlocker(): string | undefined {
    if (this.quitting) return "the app is quitting";
    if (this.busy !== undefined) return "a stage is already running here (" + (this.runningState?.label ?? this.busy) + "): /cancel it first";
    if (this.replayer !== undefined && !this.store.getSnapshot().ui.replay.done) return "a replay is playing: /open " + (this.runIdValue ?? "<runId>") + " goes back to the run";
    return undefined;
  }

  async migrate(c: Extract<Command, { kind: "migrate" }>): Promise<void> {
    const blocker = this.startBlocker();
    if (blocker) return this.warn(blocker);
    this.busy = "migrate";
    try {
      const base = this.deps.config;
      let cfg = base;
      let worker: WorkerSpec | undefined;
      if (c.worker !== undefined) {
        worker = parseWorker(c.worker, base.worker);
        cfg = Object.create(base) as Config;
        cfg.worker = worker;
      }
      // Everything that can be wrong with the input is checked before the question, so nobody confirms something that cannot run.
      if (!isGithubUrl(c.input)) {
        if (/^[a-z]+:\/\//i.test(c.input.trim())) throw new ConfigError("only https://github.com/<owner>/<repo> URLs are supported: " + c.input);
        const folder = path.resolve(c.input.trim());
        let isDir = false;
        try {
          isDir = fs.statSync(folder).isDirectory();
        } catch {
          // reported below
        }
        if (!isDir) throw new ConfigError("input folder does not exist: " + folder);
      }
      requireSubqKey(cfg);
      const yes = await this.confirmCost({
        title: "Start migrating " + c.input + " to " + c.to + "?",
        what: ["runs every stage: pack → lift → red → lower → verify", "input " + c.input + " → " + c.to + (c.framework ? " (" + c.framework + ")" : ""), "worker " + workerLabel(cfg.worker) + (c.review ? " · pauses after lift so you can review the IR" : "")],
        stages: ["pack", "lift", "red", "lower", "verify"],
        cfg,
      });
      if (!yes) return this.say("cancelled: nothing was started", "dim");
      const run = await createRun(cfg, { input: c.input, to: c.to, ...(c.framework ? { framework: c.framework } : {}) });
      if (worker) this.workerOverrides.set(run.id, worker);
      await this.detach();
      this.store.reset(readRunInfo(this.runsDir, run.id));
      this.runIdValue = run.id;
      this.say("run " + run.id, "accent");
      await this.drive(run, "migrate", { finish: true, ...(c.review ? { review: true } : {}) });
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = undefined;
      this.refreshMode();
    }
  }

  /** Runs stages of the open run. Resolves with the result, or undefined when nothing was started. */
  async startStages(spec: StartSpec): Promise<StageRunResult | undefined> {
    const blocker = this.startBlocker();
    if (blocker) {
      this.warn(blocker);
      return undefined;
    }
    const id = this.runIdValue;
    if (id === undefined) {
      this.warn("no run open: /open <runId> or /migrate <repo> --to <lang>");
      return undefined;
    }
    this.busy = spec.label;
    try {
      if (this.drivenElsewhere(id)) {
        this.warn("this run is running in another process; you can watch it");
        return undefined;
      }
      const cfg = this.cfgFor(id);
      const run = await openRun(cfg, id);
      const plan = planStages(run.state, spec.opts);
      if (!spec.confirmed && needsCostGuard(plan)) {
        requireSubqKey(cfg);
        const yes = await this.confirmCost({
          title: spec.label === "resume" ? "Resume " + id + "?" : "Run " + plan.join(" → ") + " on " + id + "?",
          what: ["stages to run: " + plan.join(" → ")],
          stages: plan,
          cfg,
          runSpentUsd: run.state.totals.savant.costUsd,
        });
        if (!yes) {
          this.say("cancelled: nothing was run", "dim");
          return undefined;
        }
      }
      return await this.drive(run, spec.label, spec.opts);
    } catch (e) {
      this.fail(e);
      return undefined;
    } finally {
      this.busy = undefined;
      this.refreshMode();
    }
  }

  /** The stages themselves: events go to the store through run.events, and the result is reported in the feed. */
  private async drive(run: Run, label: string, opts: StartSpec["opts"]): Promise<StageRunResult> {
    await this.detach();
    const epoch = ++this.epoch;
    // Catch up with what the run folder holds (the events of an earlier session, or run_started of a new run), then follow live.
    this.store.feedMany(await run.events.readAll());
    const unsubscribe = run.events.subscribe((e) => {
      if (this.epoch === epoch) this.store.feed(e);
    });
    const abort = new AbortController();
    let settle!: (r: StageRunResult) => void;
    const state: Running = { label, runId: run.id, abort, cancelling: false, reviewEdited: false, promise: new Promise<StageRunResult>((r) => (settle = r)) };
    void (async (): Promise<void> => {
      let result: StageRunResult;
      try {
        result = await runStages(run, {
          ...opts,
          ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
          signal: abort.signal,
          log: (line) => this.say(line),
          onReview: (irPath) => this.reviewPause(irPath, state),
        });
      } catch (e) {
        result = { status: "failed", ran: [], error: e };
      }
      await run.events.flush().catch(() => undefined);
      unsubscribe();
      settle(result);
    })();
    this.runningState = state;
    this.refreshMode();
    const result = await state.promise;
    this.runningState = undefined;
    this.report(result, run.state.awaitingReview === true);
    if (!this.quitting && this.epoch === epoch) this.attach(this.store.getSnapshot().view.lastSeq, epoch);
    this.refreshMode();
    if (state.reviewEdited && run.state.awaitingReview && result.status === "partial" && !this.quitting) {
      this.say("your edit is saved: re-checking the IR, then going on with the remaining stages", "accent");
      this.busy = undefined;
      await this.startStages({ label: "resume", opts: { finish: true }, confirmed: true });
    }
    return result;
  }

  private report(result: StageRunResult, reviewPause: boolean): void {
    if (result.cancelled) {
      // Nothing to add: the run's own "run cancelled during X; resume continues from X" line is in the feed.
    } else if (result.status === "failed") {
      this.say("error: " + redactError(result.error) + (result.failedStage ? " (in " + result.failedStage + ")" : ""), "err");
      this.say("fix it if you can, then /resume continues from the stage that failed", "dim");
    } else if (result.status === "partial" && !reviewPause) {
      this.say("finished, but not everything passes yet: /resume or /lower tries again", "warn");
    }
    // A review pause needs no line here: the log lines already say what to do next.
  }

  /** The review pause: the editor opens on the IR (the terminal is handed over while it runs). */
  private async reviewPause(irPath: string, state: Running): Promise<void> {
    const editor = this.deps.editor;
    if (!editor || !editor.available()) {
      this.warn("no $EDITOR or $VISUAL is set: edit " + irPath + " yourself, then type /resume");
      return;
    }
    this.say("opening " + irPath + " in your editor; save and quit it to go on", "accent");
    try {
      await this.terminal?.suspend();
      await editor.open(irPath);
      state.reviewEdited = true;
    } finally {
      await this.terminal?.resume();
    }
  }

  // ───────────────────────── cancel, questions, quitting ─────────────────────────

  /** Stops the running stage at the next safe point (or closes the open question). */
  cancel(): void {
    if (this.dialog) {
      this.answerDialog(false);
      return;
    }
    const run = this.runningState;
    if (!run) {
      this.say("nothing is running here", "dim");
      return;
    }
    if (!run.cancelling) this.say("cancelling " + run.label + ": it stops at the next safe point, and /resume continues it", "warn");
    run.cancelling = true;
    run.abort.abort();
    this.refreshMode();
  }

  private confirmCost(q: { title: string; what: string[]; stages: readonly StageName[]; cfg: Config; runSpentUsd?: number }): Promise<boolean> {
    return (async () => {
      const today = spendToday(await listRuns(this.deps.config), new Date(this.now()));
      const dialog = costDialog({
        title: q.title,
        what: q.what,
        stages: q.stages,
        today,
        runLimitUsd: q.cfg.limits.maxRunUsd,
        ...(q.runSpentUsd !== undefined ? { runSpentUsd: q.runSpentUsd } : {}),
      });
      return this.deps.confirm ? this.deps.confirm(dialog) : this.askDialog(dialog);
    })();
  }

  private askDialog(d: Omit<DialogState, "id">): Promise<boolean> {
    this.dialog?.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.store.openDialog(d);
      this.dialog = {
        resolve: (yes) => {
          this.dialog = undefined;
          this.store.closeDialog();
          resolve(yes);
        },
      };
    });
  }

  /** y / Enter (true) or n / Esc (false) on the open question. */
  answerDialog(yes: boolean): void {
    this.dialog?.resolve(yes);
  }

  /**
   * Leaving: the running stage is cancelled and given up to 10 s to stop, so that it is marked failed and resume can
   * continue it. Then following and replaying stop.
   */
  async shutdown(waitMs: number = SHUTDOWN_WAIT_MS): Promise<{ stopped: boolean }> {
    this.quitting = true;
    this.store.setSession({ quitting: true });
    this.answerDialog(false);
    let stopped = true;
    const run = this.runningState;
    if (run) {
      run.cancelling = true;
      run.abort.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      stopped = await Promise.race([
        run.promise.then(() => true, () => true),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), waitMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    await this.detach();
    return { stopped };
  }
}

function stageSpec(c: Extract<Command, { kind: "stage" }>): StartSpec {
  switch (c.stage) {
    case "lift":
      return { label: "lift", opts: { from: "lift", to: "lift", force: c.force, ...(c.review ? { review: true } : {}) } };
    case "red":
      return { label: "red", opts: { from: "red", to: "red", force: c.force } };
    case "lower":
      // Like `submigrate lower`: it always runs again; modules that are already green are skipped inside the stage.
      return { label: "lower", opts: { from: "lower", to: "lower", force: true, ...(c.concurrency ? { concurrency: c.concurrency } : {}) } };
    case "verify":
      return { label: "verify", opts: { from: "verify", to: "verify", force: true, ...(c.looseErrors ? { looseErrors: true } : {}), ...(c.regenerateOracles ? { regenerateOracles: true } : {}) } };
  }
}

export type { RunState };
