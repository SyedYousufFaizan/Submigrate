// The app's state: the ViewState folded from run events (the same reduce() the CLI and the Studio use) plus the
// terminal-only UI state (focus, selection, feed scroll, replay status). Plain TS: no OpenTUI, no React.
// Works with React's useSyncExternalStore: subscribe(fn) and getSnapshot() are bound arrow functions.
import type { RunEvent, StageName } from "@submigrate/schemas";
import { initialView, reduce, type ViewModule, type ViewState } from "@submigrate/schemas/view";
import { clamp } from "./text";

export type Focus = "feed" | "modules";
export type ReplaySpeed = 1 | 5 | 20 | "instant";
export const SPEEDS: readonly ReplaySpeed[] = [1, 5, 20, "instant"];

export interface ReplayStatus {
  /** True while a timed replay is part of this session (false for a plain "load everything" view). */
  active: boolean;
  speed: ReplaySpeed;
  paused: boolean;
  /** Events fed so far, and how many there are in all. */
  position: number;
  total: number;
  done: boolean;
}

/** What the header shows about the run itself; filled from run.json and, failing that, the run_started event. */
export interface RunInfo {
  runId?: string;
  /** "jmespath.py" */
  project?: string;
  sourceLanguage?: string;
  targetLanguage?: string;
}

export interface UiState {
  focus: Focus;
  /** Index into the ordered module list. */
  selectedModule: number;
  /** How many lines the feed is scrolled up from the bottom. 0 = following the newest line. */
  feedOffset: number;
  replay: ReplayStatus;
}

export interface StoreMeta {
  eventCount: number;
  firstTs?: string;
  lastTs?: string;
  /** Wave number (0-based) of the latest wave_started event. */
  currentWave: number | null;
  stageStartedAt: Partial<Record<StageName, string>>;
  /** From the run_started event. */
  started?: { input: string; target: string; worker: string };
  /** Lines of events.jsonl that could not be read and were skipped. */
  skippedLines: number;
}

export interface Snapshot {
  view: ViewState;
  meta: StoreMeta;
  ui: UiState;
  run: RunInfo;
}

export function initialReplay(): ReplayStatus {
  return { active: false, speed: "instant", paused: false, position: 0, total: 0, done: false };
}

/** Modules in display order: by wave, then in the order they were first announced. */
export function orderedModules(view: ViewState): ViewModule[] {
  return Object.values(view.modules)
    .map((m, i) => ({ m, i }))
    .sort((a, b) => a.m.wave - b.m.wave || a.i - b.i)
    .map((x) => x.m);
}

export class TuiStore {
  private snap: Snapshot;
  private readonly listeners = new Set<() => void>();

  constructor(init: { run?: RunInfo } = {}) {
    const run = init.run ?? {};
    const initView = run.runId !== undefined ? initialView({ runId: run.runId }) : initialView();
    this.snap = {
      view: initView,
      meta: { eventCount: 0, currentWave: null, stageStartedAt: {}, skippedLines: 0 },
      ui: { focus: "feed", selectedModule: 0, feedOffset: 0, replay: initialReplay() },
      run,
    };
  }

  getSnapshot = (): Snapshot => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private set(next: Snapshot): void {
    this.snap = next;
    for (const fn of [...this.listeners]) fn();
  }

  /** The single way events get in, for live runs, attached runs and replays alike. */
  feed(e: RunEvent): void {
    this.feedMany([e]);
  }

  /** Feeds several events and tells subscribers once. */
  feedMany(events: readonly RunEvent[]): void {
    const { view: v0, meta: m0, ui } = this.snap;
    let view = v0;
    let meta = m0;
    let newLines = 0;
    for (const e of events) {
      const next = reduce(view, e);
      if (next === view) continue; // already seen (seq not newer)
      if (next.terminal !== view.terminal) newLines++;
      view = next;
      meta = { ...meta, eventCount: meta.eventCount + 1, lastTs: e.ts };
      if (meta.firstTs === undefined) meta.firstTs = e.ts;
      if (e.type === "stage_started") meta.stageStartedAt = { ...meta.stageStartedAt, [e.payload.stage]: e.ts };
      else if (e.type === "wave_started") meta.currentWave = e.payload.wave;
      else if (e.type === "run_started") meta.started = { input: e.payload.input, target: e.payload.target, worker: e.payload.worker };
    }
    if (view === v0) return;
    // A scrolled-up reader keeps their place while new lines arrive.
    const feedOffset = ui.feedOffset > 0 ? Math.min(ui.feedOffset + newLines, Math.max(0, view.terminal.length - 1)) : 0;
    this.set({ ...this.snap, view, meta, ui: { ...ui, feedOffset } });
  }

  setRunInfo(info: RunInfo): void {
    this.set({ ...this.snap, run: { ...this.snap.run, ...info } });
  }

  setSkipped(skippedLines: number): void {
    this.set({ ...this.snap, meta: { ...this.snap.meta, skippedLines } });
  }

  setReplay(patch: Partial<ReplayStatus>): void {
    const replay = { ...this.snap.ui.replay, ...patch };
    this.set({ ...this.snap, ui: { ...this.snap.ui, replay } });
  }

  setFocus(focus: Focus): void {
    if (focus === this.snap.ui.focus) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, focus } });
  }

  /** Tab / Shift-Tab. With the side panel hidden there is only the feed to focus. */
  cycleFocus(hasSidePanel: boolean): void {
    const next: Focus = hasSidePanel && this.snap.ui.focus === "feed" ? "modules" : "feed";
    this.setFocus(next);
  }

  moveSelection(delta: number): void {
    const count = Object.keys(this.snap.view.modules).length;
    if (count === 0) return;
    const selectedModule = clamp(this.snap.ui.selectedModule + delta, 0, count - 1);
    if (selectedModule === this.snap.ui.selectedModule) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, selectedModule } });
  }

  /** Scrolls the feed by lines (positive = back in time). `visibleRows` is how many lines the feed shows right now. */
  scrollFeed(linesUp: number, visibleRows: number): void {
    const max = Math.max(0, this.snap.view.terminal.length - visibleRows);
    const feedOffset = clamp(this.snap.ui.feedOffset + linesUp, 0, max);
    if (feedOffset === this.snap.ui.feedOffset) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, feedOffset } });
  }

  /** End: jump back to the newest line and follow again. */
  followFeed(): void {
    if (this.snap.ui.feedOffset === 0) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, feedOffset: 0 } });
  }

  /** Home: jump to the oldest line. */
  feedToTop(visibleRows: number): void {
    this.scrollFeed(Number.MAX_SAFE_INTEGER / 2, visibleRows);
  }
}
