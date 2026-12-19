// Turns a store snapshot into what each part of the screen shows: rows of colored text, as plain data.
// Components only draw these rows, so the numbers and wording are tested without a terminal. Plain TS.
import { STAGES, type StageName } from "@submigrate/schemas";
import { formatInt, formatUsd, kpis, type ViewModule, type ViewState } from "@submigrate/schemas/view";
import { projectName } from "./runs";
import { orderedModules, type DialogState, type Note, type Snapshot } from "./store";
import { speedLabel } from "./replay";
import { clamp, clipText, fitRow, seg, segsLen, wrapLine, wrapText, type Seg, type Tone } from "./text";

// ───────────────────────── layout ─────────────────────────

/** Rows used by everything except the feed and the side panel: header, KPI bar, replay status, key hints. */
export const CHROME_ROWS = 4;
/** The input bar: a bordered box with one line of text. */
export const INPUT_ROWS = 3;
/** The side panel is hidden below this many columns (TUI_PLAN §5.1). */
export const SIDE_PANEL_MIN_WIDTH = 100;
export const MIN_WIDTH = 40;
export const MIN_HEIGHT = 8;

export interface Layout {
  tooSmall: boolean;
  /** The input bar is part of the screen (the app has a controller). */
  withInput: boolean;
  showSide: boolean;
  sideWidth: number;
  /** Outer width of the feed box (border included). */
  feedWidth: number;
  /** Height of the row holding the feed and the side panel (borders included). */
  bodyHeight: number;
  /** Lines of text the feed can show. */
  feedRows: number;
  /** Characters per feed line. */
  feedCols: number;
  /** Rows of text inside the side panel. */
  sideRows: number;
  sideCols: number;
}

export function computeLayout(width: number, height: number, opts: { input?: boolean } = {}): Layout {
  const withInput = opts.input === true;
  const showSide = width >= SIDE_PANEL_MIN_WIDTH;
  const sideWidth = showSide ? clamp(Math.round(width * 0.28), 30, 44) : 0;
  const feedWidth = width - sideWidth;
  const bodyHeight = Math.max(3, height - CHROME_ROWS - (withInput ? INPUT_ROWS : 0));
  return {
    tooSmall: width < MIN_WIDTH || height < MIN_HEIGHT + (withInput ? INPUT_ROWS : 0),
    withInput,
    showSide,
    sideWidth,
    feedWidth,
    bodyHeight,
    feedRows: Math.max(1, bodyHeight - 2),
    feedCols: Math.max(1, feedWidth - 4), // border + one space of padding each side
    sideRows: Math.max(1, bodyHeight - 2),
    sideCols: Math.max(1, sideWidth - 4),
  };
}

// ───────────────────────── header ─────────────────────────

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (s < 600) return m + "m " + String(s % 60).padStart(2, "0") + "s";
  if (m < 60) return m + "m";
  return Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
}

/** Time spent working: finished stages' durations plus the running stage so far (waiting between stages is not counted). */
export function elapsedMs(snap: Snapshot): number {
  const { view, meta } = snap;
  let total = 0;
  for (const st of STAGES) {
    const s = view.stages[st];
    if (s.durationMs !== undefined) total += s.durationMs;
    else if (s.status === "running") {
      const startedAt = meta.stageStartedAt[st];
      if (startedAt !== undefined && meta.lastTs !== undefined) total += Math.max(0, Date.parse(meta.lastTs) - Date.parse(startedAt));
    }
  }
  return total;
}

export interface StageLabel {
  text: string;
  tone: Tone;
}

export function stageLabel(snap: Snapshot): StageLabel {
  const { view, meta } = snap;
  const running = STAGES.find((st) => view.stages[st].status === "running");
  if (running) {
    const waves = view.waveCount;
    const wave = running === "lower" && waves > 1 && meta.currentWave !== null ? " wave " + meta.currentWave + "/" + (waves - 1) : "";
    return { text: running.toUpperCase() + wave, tone: "accent" };
  }
  const failed = STAGES.find((st) => view.stages[st].status === "failed");
  if (failed) return { text: failed.toUpperCase() + " failed", tone: "err" };
  if (STAGES.every((st) => view.stages[st].status === "done")) {
    return view.finished === "partial" ? { text: "PARTIAL", tone: "warn" } : { text: "DONE", tone: "ok" };
  }
  const lastDone = [...STAGES].reverse().find((st: StageName) => view.stages[st].status === "done");
  if (lastDone) return { text: lastDone.toUpperCase() + " done", tone: "ok" };
  return { text: meta.eventCount === 0 ? "waiting" : "starting", tone: "dim" };
}

/** "jmespath.py → go" from run.json, or "<input> → <target>" from the run_started event. */
export function pairText(snap: Snapshot): string {
  const { run, meta } = snap;
  const project = run.project ?? (meta.started ? projectName(meta.started.input) : undefined);
  const target = run.targetLanguage ?? meta.started?.target;
  if (project && target) return project + " → " + target;
  return project ?? target ?? run.runId ?? "no run";
}

export function headerSegs(snap: Snapshot, width: number): Seg[] {
  const { view } = snap;
  const k = kpis(view);
  const stage = stageLabel(snap);
  const left: Seg[] = [seg(" "), seg("SubMigrate", "accent", true), seg(" · ", "dim"), seg(pairText(snap)), seg(" · ", "dim"), seg(stage.text, stage.tone, true)];
  if (view.fixture) left.push(seg(" · ", "dim"), seg("FIXTURE", "warn"));
  const cache = k.cacheHitWarmPct === null ? "—" : Math.round(k.cacheHitWarmPct) + "%";
  const right: Seg[] = [
    seg(formatUsd(k.savantCostUsd)),
    seg(" · ", "dim"),
    seg("cache " + cache, k.cacheHitWarmPct === null ? "dim" : "text"),
    seg(" · ", "dim"),
    seg(formatElapsed(elapsedMs(snap))),
    seg(" "),
  ];
  return fitRow(left, right, width);
}

// ───────────────────────── KPI bar ─────────────────────────

const BAR_MIN = 6;
const BAR_MAX = 28;

export function progressBar(done: number, total: number, cells: number): string {
  const filled = total > 0 ? Math.round((clamp(done / total, 0, 1)) * cells) : 0;
  return "▕" + "█".repeat(filled) + "░".repeat(cells - filled) + "▏";
}

export function formatSpeedup(x: number): string {
  if (x >= 1) return x.toFixed(2) + "×";
  return x > 0 ? (1 / x).toFixed(1) + "× slower" : "—";
}

export function kpiSegs(snap: Snapshot, width: number): Seg[] {
  const view = snap.view;
  const k = kpis(view);
  const fixtures = view.totals.fixtures ?? null;
  const dash = (): Seg => seg("—", "dim");
  const sep = (): Seg => seg("  ·  ", "dim");
  const testsOk = k.tests !== null && k.tests.total > 0 && k.tests.passed === k.tests.total;
  const parityOk = k.parity !== null && k.parity.matched === k.parity.total;
  const fixturesOk = fixtures !== null && fixtures.passed === fixtures.total;

  const rest: Seg[] = [
    sep(),
    seg("fixtures ", "dim"),
    fixtures ? seg(formatInt(fixtures.passed) + "/" + formatInt(fixtures.total), fixturesOk ? "ok" : "warn") : dash(),
    sep(),
    seg("parity ", "dim"),
    k.parity ? seg(k.parity.matched + "/" + k.parity.total, parityOk ? "ok" : "warn") : dash(),
    sep(),
    seg("speedup ", "dim"),
    k.speedupX !== null ? seg(formatSpeedup(k.speedupX), "text") : dash(),
  ];
  const testsHead: Seg[] = [seg(" tests ", "dim")];
  if (!k.tests) return [...testsHead, dash(), ...rest];
  const label = seg(k.tests.passed + "/" + k.tests.total, testsOk ? "ok" : "text");
  const fixed = segsLen(testsHead) + label.t.length + 1 + segsLen(rest);
  const cells = clamp(width - fixed - 2, 0, BAR_MAX);
  if (cells < BAR_MIN) return [...testsHead, label, ...rest];
  return [...testsHead, label, seg(" "), seg(progressBar(k.tests.passed, k.tests.total, cells), testsOk ? "ok" : "accent"), ...rest];
}

// ───────────────────────── replay status and key hints ─────────────────────────

export function statusSegs(snap: Snapshot, width: number): Seg[] {
  const r = snap.ui.replay;
  const s = snap.session;
  const left: Seg[] = [];
  if (s.quitting) {
    left.push(seg(" quitting…", "warn", true));
  } else if (s.running !== null) {
    left.push(seg(" ● live", "accent", true), seg(" · ", "dim"), seg(s.cancelling ? s.running + " · cancelling…" : s.running, s.cancelling ? "warn" : "text"));
  } else if (r.active) {
    if (r.done) left.push(seg(" ✓ replay finished", "ok"));
    else if (r.paused) left.push(seg(" ❚❚ paused", "warn", true));
    else left.push(seg(" ▶ replay " + speedLabel(r.speed), "accent", true));
    if (!r.done && r.paused) left.push(seg(" at " + speedLabel(r.speed), "dim"));
    left.push(seg(" · ", "dim"), seg(r.position + "/" + r.total + " events"));
  } else if (s.mode === "attached") {
    left.push(seg(" ◉ attached", "info", true), seg(" · ", "dim"), seg("following a run that another process drives · " + snap.meta.eventCount + " events"));
  } else {
    left.push(seg(" " + s.mode + " · ", "dim"), seg("loaded ", "dim"), seg(snap.meta.eventCount + " events"));
  }
  if (s.notice) left.push(seg(" · ", "dim"), seg(s.notice, "warn"));
  if (snap.meta.skippedLines > 0) left.push(seg(" · ", "dim"), seg(snap.meta.skippedLines + " unreadable line" + (snap.meta.skippedLines === 1 ? "" : "s") + " skipped", "warn"));
  const id = snap.run.runId;
  const right = id ? [seg(clipText(id, Math.max(12, Math.floor(width / 2))), "dim"), seg(" ")] : [];
  return fitRow(left, right, width);
}

export function hintLine(snap: Snapshot, width: number, opts: { input?: boolean } = {}): string {
  const { ui, session } = snap;
  const optional: string[] = [];
  let tail = "q quit";
  if (opts.input && ui.focus === "input") {
    optional.push("⏎ send", "↑↓ history", "tab panels", "/help");
    tail = session.running !== null ? "ctrl-c cancel run" : "ctrl-c quit";
  } else {
    if (ui.replay.active && !ui.replay.done) optional.push("space pause/resume", "1-4 speed (1× 5× 20× instant)");
    optional.push(ui.focus === "modules" ? "↑↓ select module" : "↑↓ PgUp PgDn scroll");
    if (ui.focus === "feed" && ui.feedOffset > 0) optional.push("End follow");
    optional.push(opts.input ? "tab next panel · esc input" : "tab switch panel");
    if (session.running !== null && opts.input) optional.push("ctrl-c cancel run");
  }
  const room = width - 1;
  // The last hint always stays; the other hints are dropped from the end until the line fits.
  while (optional.length > 0 && [...optional, tail].join(" · ").length > room) optional.pop();
  return " " + clipText([...optional, tail].join(" · "), room);
}

// ───────────────────────── feed ─────────────────────────

export interface FeedLine {
  key: string;
  text: string;
  tone: Tone;
}

function toneOfLine(level: "info" | "warn" | "error", text: string): Tone {
  if (level === "error") return "err";
  if (level === "warn") return "warn";
  const first = text.trimStart().charAt(0);
  if (first === "▸") return "accent";
  if (first === "✓") return "ok";
  if (first === "⇢" || first === "⇠") return "info";
  if (first === "⚑") return "warn";
  if (first === "·") return "dim";
  return "text";
}

/**
 * Every line of the feed in order: the run's own lines (from its events) with the app's notes placed where they were said.
 * Notes longer than `cols` wrap onto more lines (the run's own lines are cut by visibleFeed instead).
 */
export function feedEntries(view: ViewState, notes: readonly Note[], cols = 0): FeedLine[] {
  const out: FeedLine[] = [];
  let n = 0;
  const takeNote = (note: Note): void => {
    wrapLine(note.text, cols).forEach((text, i) => out.push({ key: "n" + note.id + "." + i, text, tone: note.tone }));
  };
  for (const e of view.terminal) {
    while (n < notes.length && notes[n]!.afterSeq < e.seq) takeNote(notes[n++]!);
    out.push({ key: "e" + e.seq, text: e.text, tone: toneOfLine(e.level, e.text) });
  }
  while (n < notes.length) takeNote(notes[n++]!);
  return out;
}

/** The feed lines on screen: the newest `rows` lines, or the lines `feedOffset` back from them. Each is clipped to `cols`. */
export function visibleFeed(entries: readonly FeedLine[], feedOffset: number, rows: number, cols: number): { lines: FeedLine[]; offset: number } {
  const offset = clamp(feedOffset, 0, Math.max(0, entries.length - rows));
  const end = entries.length - offset;
  const start = Math.max(0, end - rows);
  return { offset, lines: entries.slice(start, end).map((e) => ({ key: e.key, text: clipText(e.text, cols), tone: e.tone })) };
}

// ───────────────────────── modules ─────────────────────────

export function moduleIcon(status: ViewModule["status"]): { ch: string; tone: Tone } {
  switch (status) {
    case "green":
      return { ch: "✓", tone: "ok" };
    case "coding":
    case "oracle":
      return { ch: "●", tone: "accent" };
    case "healing":
    case "escalated":
      return { ch: "●", tone: "warn" };
    case "failed":
    case "reverted":
      return { ch: "✗", tone: "err" };
    case "pending":
      return { ch: "○", tone: "dim" };
  }
}

export interface ModuleRow {
  id: string;
  selected: boolean;
  segs: Seg[];
}

/** Rows for the side panel, windowed so the selected module stays visible. */
export function moduleRows(snap: Snapshot, rows: number, cols: number): { rows: ModuleRow[]; total: number; selectedIndex: number } {
  const mods = orderedModules(snap.view);
  const selectedIndex = clamp(snap.ui.selectedModule, 0, Math.max(0, mods.length - 1));
  const nameW = Math.max(4, Math.min(Math.max(...mods.map((m) => m.id.length), 4), cols - 4 - 6));
  const start = clamp(selectedIndex - Math.floor(rows / 2), 0, Math.max(0, mods.length - rows));
  const shown = mods.slice(start, start + rows);
  const out: ModuleRow[] = shown.map((m, i) => {
    const icon = moduleIcon(m.status);
    const counts = m.tests ? m.tests.passed + "/" + m.tests.total : "—";
    const selected = start + i === selectedIndex;
    return {
      id: m.id,
      selected,
      segs: [
        seg(selected ? "▸ " : "  ", "accent"),
        seg(icon.ch, icon.tone),
        seg(" " + clipText(m.id, nameW).padEnd(nameW) + " "),
        seg(counts.padStart(5), m.tests ? (m.tests.passed === m.tests.total ? "ok" : "text") : "dim"),
      ],
    };
  });
  return { rows: out, total: mods.length, selectedIndex };
}

/** One line about the selected module under the list, e.g. "wave 3 · attempt 2 · healing". */
export function moduleDetail(snap: Snapshot, cols: number): string[] {
  const mods = orderedModules(snap.view);
  const m = mods[clamp(snap.ui.selectedModule, 0, Math.max(0, mods.length - 1))];
  if (!m) return [];
  const head = "wave " + m.wave + (m.attempt > 0 ? " · attempt " + m.attempt : "") + " · " + m.status;
  const lines = [clipText(head, cols)];
  if (m.note) lines.push(clipText(m.note.replace(/\s+/g, " "), cols));
  return lines;
}

/** Compact module summary for the feed's title when the side panel is hidden: "5✓ 1● 2○". */
export function moduleSummary(view: ViewState): string {
  const c = { ok: 0, work: 0, wait: 0, bad: 0 };
  for (const m of Object.values(view.modules)) {
    const ch = moduleIcon(m.status).ch;
    if (ch === "✓") c.ok++;
    else if (ch === "●") c.work++;
    else if (ch === "✗") c.bad++;
    else c.wait++;
  }
  const total = c.ok + c.work + c.wait + c.bad;
  if (total === 0) return "";
  return [c.ok && c.ok + "✓", c.work && c.work + "●", c.wait && c.wait + "○", c.bad && c.bad + "✗"].filter(Boolean).join(" ");
}

// ───────────────────────── /status ─────────────────────────

const STAGE_ICON: Record<string, string> = { done: "✓", running: "●", failed: "✗", skipped: "–", pending: "○" };

/** The lines /status puts in the feed: run, stages, modules, numbers, what the app is doing. */
export function statusReport(snap: Snapshot): string[] {
  const { view, session, run } = snap;
  if (snap.meta.eventCount === 0 && run.runId === undefined) return ["no run open: /migrate <repo> --to <lang> starts one, /runs lists earlier ones"];
  const k = kpis(view);
  const lines: string[] = [];
  lines.push("run " + (run.runId ?? view.runId ?? "?") + " · " + pairText(snap) + (snap.meta.started ? " · worker " + snap.meta.started.worker : ""));
  lines.push(
    "stages  " +
      STAGES.map((st) => {
        const s = view.stages[st];
        return st + " " + (STAGE_ICON[s.status] ?? "?") + (s.durationMs !== undefined ? " " + formatElapsed(s.durationMs) : "");
      }).join(" · "),
  );
  const mods = orderedModules(view);
  if (mods.length > 0) {
    const counts = new Map<string, number>();
    for (const m of mods) counts.set(m.status, (counts.get(m.status) ?? 0) + 1);
    lines.push("modules " + mods.length + ": " + [...counts].map(([s, n]) => n + " " + s).join(" · "));
  }
  const parts: string[] = [];
  if (k.tests) parts.push("tests " + k.tests.passed + "/" + k.tests.total);
  if (view.totals.fixtures) parts.push("fixtures " + formatInt(view.totals.fixtures.passed) + "/" + formatInt(view.totals.fixtures.total));
  if (k.parity) parts.push("parity " + k.parity.matched + "/" + k.parity.total);
  if (k.speedupX !== null) parts.push("speedup " + formatSpeedup(k.speedupX));
  if (parts.length > 0) lines.push(parts.join(" · "));
  const cache = k.cacheHitWarmPct === null ? "" : " · cache " + Math.round(k.cacheHitWarmPct) + "%";
  lines.push("Savant " + formatUsd(k.savantCostUsd) + " · " + view.totals.savant.calls + " calls" + cache + " · worked " + formatElapsed(elapsedMs(snap)));
  if (view.finished) lines.push("run finished: " + view.finished);
  const what = session.running !== null ? "running " + session.running + (session.cancelling ? " (cancelling)" : "") : session.mode === "attached" ? "another process is running this run" : "nothing running here";
  lines.push("mode " + session.mode + " · " + what);
  return lines;
}

// ───────────────────────── confirm dialog ─────────────────────────

export interface DialogLine {
  text: string;
  tone: Tone;
  bold?: boolean;
}

/** The question as rows of text that fit `cols` × `rows`: title, details, warnings, then the key hint (always last). Long text is cut with "…". */
export function dialogLines(d: DialogState, cols: number, rows: number): DialogLine[] {
  const head: DialogLine[] = wrapText(d.title, cols).map((text) => ({ text, tone: "accent" as Tone, bold: true }));
  const body: DialogLine[] = [
    ...d.lines.flatMap((l) => wrapText(l, cols).map((text) => ({ text, tone: "text" as Tone }))),
    ...d.warnings.flatMap((l) => wrapText("⚠ " + l, cols).map((text) => ({ text, tone: "warn" as Tone }))),
  ];
  const hint: DialogLine = { text: clipText(d.hint, cols), tone: "dim" };
  const room = Math.max(0, rows - head.length - 3); // a blank row under the title, one above the hint, and the hint itself
  const shown = body.length > room ? [...body.slice(0, Math.max(0, room - 1)), { text: "…", tone: "dim" as Tone }] : body;
  const blank: DialogLine = { text: "", tone: "text" };
  return [...head, blank, ...shown, blank, hint].slice(0, Math.max(rows, 1));
}
