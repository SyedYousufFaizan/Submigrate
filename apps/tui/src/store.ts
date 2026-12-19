// The app's state: the ViewState folded from run events (the same reduce() the CLI and the Studio use) plus the
// terminal-only UI state (focus, selection, feed scroll, replay status). Plain TS: no OpenTUI, no React.
// Works with React's useSyncExternalStore: subscribe(fn) and getSnapshot() are bound arrow functions.
import type { RunEvent, StageName } from "@submigrate/schemas";
import { initialView, reduce, type ViewModule, type ViewState } from "@submigrate/schemas/view";
import { clamp, wrapLine, type Tone } from "./text";

export type Focus = "input" | "feed" | "modules";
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

/** What the controller is doing with the open run: nothing, replaying it, driving it here, or following another process. */
export type SessionMode = "idle" | "replay" | "live" | "attached";

export interface SessionState {
  mode: SessionMode;
  /** What this process is running right now ("lower", "resume", "migrate"…), or null. */
  running: string | null;
  /** Cancel was requested and the stage has not stopped yet. */
  cancelling: boolean;
  /** One line for the status bar, e.g. "press Ctrl-C again to quit". */
  notice: string | null;
  quitting: boolean;
}

/** A yes/no question over the screen (the cost guard). */
export interface DialogState {
  id: number;
  title: string;
  lines: string[];
  warnings: string[];
  /** Shown on the last row, e.g. "y / Enter run · n / Esc cancel". */
  hint: string;
}

/** A line the app itself says (help, errors, "cancelled"), shown in the feed among the run's own lines. */
export interface Note {
  id: number;
  /** The run's last seq when the note was added: the note sits after the lines up to that seq. */
  afterSeq: number;
  tone: Tone;
  text: string;
}

/** Notes kept per run (oldest dropped), like the run's own lines. */
export const NOTE_CAP = 400;

export interface UiState {
  focus: Focus;
  /** Index into the ordered module list. */
  selectedModule: number;
  /** How many lines the feed is scrolled up from the bottom. 0 = following the newest line. */
  feedOffset: number;
  replay: ReplayStatus;
  dialog: DialogState | null;
  /** Characters per feed line as drawn (0 = not known yet): the app's own notes wrap to it. */
  feedCols: number;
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
  notes: Note[];
  session: SessionState;
}

/** How many feed lines these notes take at this width (0 = unknown: one each). */
export function noteLines(notes: readonly Note[], cols: number): number {
  if (cols <= 0) return notes.length;
  let n = 0;
  for (const note of notes) n += wrapLine(note.text, cols).length;
  return n;
}

export function initialSession(): SessionState {
  return { mode: "idle", running: null, cancelling: false, notice: null, quitting: false };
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
  private noteId = 0;
  private dialogId = 0;

  constructor(init: { run?: RunInfo; focus?: Focus } = {}) {
    this.snap = this.fresh(init.run ?? {}, init.focus ?? "feed");
  }

  private fresh(run: RunInfo, focus: Focus, session: SessionState = initialSession()): Snapshot {
    const initView = run.runId !== undefined ? initialView({ runId: run.runId }) : initialView();
    return {
      view: initView,
      meta: { eventCount: 0, currentWave: null, stageStartedAt: {}, skippedLines: 0 },
      ui: { focus, selectedModule: 0, feedOffset: 0, replay: initialReplay(), dialog: null, feedCols: 0 },
      run,
      notes: [],
      session,
    };
  }

  /** Starts over for another run: an empty view, no notes, scroll and selection back at the start. Focus and the session stay. */
  reset(run: RunInfo = {}): void {
    const next = this.fresh(run, this.snap.ui.focus, this.snap.session);
    next.ui.feedCols = this.snap.ui.feedCols;
    this.set(next);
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
    const feedOffset = ui.feedOffset > 0 ? Math.min(ui.feedOffset + newLines, Math.max(0, view.terminal.length + noteLines(this.snap.notes, ui.feedCols) - 1)) : 0;
    this.set({ ...this.snap, view, meta, ui: { ...ui, feedOffset } });
  }

  /** Adds lines the app says itself to the feed. */
  note(text: string, tone: Tone = "text"): void {
    this.notes([text], tone);
  }

  notes(lines: readonly string[], tone: Tone = "text"): void {
    if (lines.length === 0) return;
    const afterSeq = this.snap.view.lastSeq;
    const added: Note[] = lines.map((text) => ({ id: ++this.noteId, afterSeq, tone, text }));
    const all = [...this.snap.notes, ...added];
    const notes = all.length > NOTE_CAP ? all.slice(all.length - NOTE_CAP) : all;
    const ui = this.snap.ui;
    const feedOffset = ui.feedOffset > 0 ? ui.feedOffset + noteLines(added, ui.feedCols) : 0;
    this.set({ ...this.snap, notes, ui: { ...ui, feedOffset } });
  }

  /** Lines in the feed as drawn: the run's own plus the app's notes (which wrap to the feed's width). */
  feedLength(): number {
    return this.snap.view.terminal.length + noteLines(this.snap.notes, this.snap.ui.feedCols);
  }

  /** The feed's width in characters changed (a resize): the notes wrap differently. */
  setFeedCols(feedCols: number): void {
    if (feedCols === this.snap.ui.feedCols) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, feedCols } });
  }

  setSession(patch: Partial<SessionState>): void {
    const next = { ...this.snap.session, ...patch };
    const cur = this.snap.session;
    if (next.mode === cur.mode && next.running === cur.running && next.cancelling === cur.cancelling && next.notice === cur.notice && next.quitting === cur.quitting) return;
    this.set({ ...this.snap, session: next });
  }

  /** Shows a yes/no question; returns its id so the caller can tell whether the same dialog is still open. */
  openDialog(d: Omit<DialogState, "id">): number {
    const id = ++this.dialogId;
    this.set({ ...this.snap, ui: { ...this.snap.ui, dialog: { ...d, id } } });
    return id;
  }

  closeDialog(): void {
    if (this.snap.ui.dialog === null) return;
    this.set({ ...this.snap, ui: { ...this.snap.ui, dialog: null } });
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

  /**
   * Tab (or Shift-Tab with reverse). The order is input → feed → modules; the input is only there when the app has one,
   * and with the side panel hidden there is no module list to focus.
   */
  cycleFocus(hasSidePanel: boolean, opts: { input?: boolean; reverse?: boolean } = {}): void {
    const order: Focus[] = [];
    if (opts.input) order.push("input");
    order.push("feed");
    if (hasSidePanel) order.push("modules");
    const at = order.indexOf(this.snap.ui.focus);
    const next = order[(Math.max(at, 0) + (opts.reverse ? order.length - 1 : 1)) % order.length]!;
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
    const max = Math.max(0, this.feedLength() - visibleRows);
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
