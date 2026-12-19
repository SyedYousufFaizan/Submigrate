// Live renderer (SPEC §15): folds RunEvents into a ViewState and prints one line per important event.
import pc from "picocolors";
import type { Run } from "@submigrate/core/run";
import type { RunEvent } from "@submigrate/schemas";
import { initialView, reduce, terminalLine, type ViewState } from "@submigrate/schemas/view";

export interface RenderOpts {
  json?: boolean;
  quiet?: boolean;
  verbose?: boolean;
  /** Override the sinks (tests). Default: stdout / stderr. Each call gets one line without the newline. */
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Force colors on or off. Default: whatever picocolors detects. */
  color?: boolean;
}

export interface Renderer {
  /** Feed one event by hand (e.g. the run_started that was emitted before the renderer attached). Duplicates are ignored. */
  feed(e: RunEvent): void;
  detach(): void;
}

type Level = "info" | "warn" | "error";

function levelOf(e: RunEvent): Level {
  switch (e.type) {
    case "error":
      return "error";
    case "log":
      return e.payload.level;
    case "build_result":
      return e.payload.ok ? "info" : "error";
    case "stage_finished":
      return e.payload.status === "failed" ? "error" : "info";
    case "module_status":
      return e.payload.status === "failed" || e.payload.status === "reverted" ? "error" : e.payload.status === "escalated" ? "warn" : "info";
    case "escalation":
      return "warn";
    case "run_finished":
      return e.payload.status === "green" ? "info" : e.payload.status === "partial" ? "warn" : "error";
    default:
      return "info";
  }
}

/** First "▸ LABEL   " chunk of a line (the terminalLine labels are padded to the same width). */
const LABEL_RE = /^▸ \S+(?: \d+)?\s*/;

/**
 * Pure: the text to print for one event (or null when it deserves no line).
 * `state` is the view before the event. With color:false the text is exactly what terminalLine returns.
 */
export function formatEventLine(e: RunEvent, state: ViewState, o: { color: boolean; verbose?: boolean }): string | null {
  const c = pc.createColors(o.color);
  let line = terminalLine(e, state);
  if (line === null) {
    if (o.verbose && e.type === "stage_started") return c.dim("  · stage " + e.payload.stage + " started");
    return null;
  }
  const level = levelOf(e);
  if (level === "error") return c.red(line);
  if (level === "warn") return c.yellow(line);
  if (line.includes("✓") || /\bGREEN\b/.test(line)) return c.green(line);
  if (line.startsWith("▸")) {
    const m = LABEL_RE.exec(line);
    if (m) line = c.cyan(c.bold(m[0].trimEnd())) + m[0].slice(m[0].trimEnd().length) + line.slice(m[0].length);
    return line;
  }
  if (e.type === "log") return c.dim(line);
  return line;
}

export function attachRenderer(run: Run, opts: RenderOpts = {}): Renderer {
  const color = opts.color ?? pc.isColorSupported;
  const out = opts.out ?? ((l: string): void => void process.stdout.write(l + "\n"));
  const err = opts.err ?? ((l: string): void => void process.stderr.write(l + "\n"));
  const pretty = opts.json ? err : out; // --json: stdout carries only NDJSON
  let state = initialView({ runId: run.id });
  let lastSeq = 0;

  const feed = (e: RunEvent): void => {
    if (e.seq <= lastSeq) return;
    lastSeq = e.seq;
    if (opts.json) out(JSON.stringify(e));
    const line = formatEventLine(e, state, { color, verbose: opts.verbose === true });
    state = reduce(state, e);
    if (line === null) return;
    if (opts.quiet && levelOf(e) === "info" && e.type !== "run_finished") return;
    pretty(line);
  };

  const unsubscribe = run.events.subscribe(feed);
  return { feed, detach: unsubscribe };
}
