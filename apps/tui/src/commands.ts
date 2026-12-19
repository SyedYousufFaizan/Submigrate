// Turns what the user typed into a typed command, or an error that says how to fix the input. Plain TS: no OpenTUI, no I/O.
// The controller (controller.ts) runs the commands; the input bar only calls parseCommand().
import { parseSpeed } from "./replay";
import type { ReplaySpeed } from "./store";

export type StageCommandName = "lift" | "red" | "lower" | "verify";

export type Command =
  | { kind: "empty" }
  | { kind: "migrate"; input: string; to: string; framework?: string; worker?: string; review: boolean }
  | { kind: "open"; runId: string }
  | { kind: "runs" }
  | { kind: "resume"; review: boolean }
  | { kind: "stage"; stage: StageCommandName; force: boolean; review: boolean; concurrency?: number; looseErrors: boolean; regenerateOracles: boolean }
  | { kind: "cancel" }
  | { kind: "status" }
  | { kind: "replay"; speed?: ReplaySpeed }
  | { kind: "export"; dir: string }
  | { kind: "diff"; arg?: string }
  | { kind: "file"; arg?: string }
  | { kind: "help"; topic?: string }
  | { kind: "quit" }
  /** Plain text without a leading slash: a question for Savant (arrives in T4). */
  | { kind: "chat"; text: string };

export type ParseResult = { ok: true; command: Command } | { ok: false; error: string };

interface FlagSpec {
  /** Without the leading dashes. */
  name: string;
  /** Placeholder for a flag that takes a value, e.g. "lang"; absent for on/off flags. */
  value?: string;
}

interface CommandSpec {
  name: string;
  usage: string;
  summary: string;
  flags: FlagSpec[];
  /** Whether it runs stages that call Savant (the cost guard asks first). */
  paid?: boolean;
}

export const COMMANDS: readonly CommandSpec[] = [
  { name: "migrate", usage: "/migrate <repo> --to <lang> [--framework f] [--worker kind[:model]] [--review]", summary: "create a run and run every stage (pack, lift, red, lower, verify)", flags: [{ name: "to", value: "lang" }, { name: "framework", value: "f" }, { name: "worker", value: "kind[:model]" }, { name: "review" }], paid: true },
  { name: "open", usage: "/open <runId>", summary: "switch to another run (history first, then live updates)", flags: [] },
  { name: "runs", usage: "/runs", summary: "list the runs in the runs folder, newest first", flags: [] },
  { name: "resume", usage: "/resume [--review]", summary: "continue from the first unfinished stage", flags: [{ name: "review" }], paid: true },
  { name: "lift", usage: "/lift [--review] [--force]", summary: "stage 1: ask Savant for the feature IR and test vectors", flags: [{ name: "review" }, { name: "force" }], paid: true },
  { name: "red", usage: "/red [--force]", summary: "stage 2: write the stubs and tests, check that the project builds", flags: [{ name: "force" }], paid: true },
  { name: "lower", usage: "/lower [--concurrency n]", summary: "stage 3: workers implement every module until the tests pass", flags: [{ name: "concurrency", value: "n" }], paid: true },
  { name: "verify", usage: "/verify [--loose-errors] [--regenerate-oracles]", summary: "stage 4: run both programs on the same vectors, compare, time", flags: [{ name: "loose-errors" }, { name: "regenerate-oracles" }], paid: true },
  { name: "cancel", usage: "/cancel", summary: "stop the running stage at the next safe point (resume continues it)", flags: [] },
  { name: "status", usage: "/status", summary: "stages, modules and totals of this run", flags: [] },
  { name: "replay", usage: "/replay [1|5|20|instant]", summary: "play this run's events back with their original timing", flags: [] },
  { name: "export", usage: "/export <dir>", summary: "copy this run (without the packed archive and the source) to a folder", flags: [] },
  { name: "diff", usage: "/diff <module>", summary: "a module's diff against its stub (comes in T5)", flags: [] },
  { name: "file", usage: "/file <path>", summary: "show a file of the workspace (comes in T5)", flags: [] },
  { name: "help", usage: "/help [command]", summary: "list the commands", flags: [] },
  { name: "quit", usage: "/quit", summary: "leave the app (a running stage is stopped first)", flags: [] },
];

const ALIASES: Record<string, string> = { exit: "quit", q: "quit", h: "help", "?": "help" };

export function commandNames(): string[] {
  return COMMANDS.map((c) => c.name);
}

export function specOf(name: string): CommandSpec | undefined {
  return COMMANDS.find((c) => c.name === name);
}

/** The help text, one string per line. With a command name: just that command. */
export function helpLines(topic?: string): string[] {
  if (topic !== undefined) {
    const name = ALIASES[topic.replace(/^\//, "")] ?? topic.replace(/^\//, "");
    const spec = specOf(name);
    if (!spec) return ["no command /" + name + "." + suggestionText(name), "type /help for the list"];
    return [spec.usage, "  " + spec.summary];
  }
  const width = Math.max(...COMMANDS.map((c) => c.usage.length));
  return [
    "commands (type text without a slash to ask Savant: coming in T4):",
    ...COMMANDS.map((c) => "  " + c.usage.padEnd(width) + "  " + c.summary),
    "keys: tab moves between input, feed and modules · esc goes back to the input · ctrl-c cancels the running stage (twice quits) · q quits when the input is not focused",
  ];
}

// ───────────────────────── tokens ─────────────────────────

/** Splits a line like a shell does: spaces separate words; 'single' and "double" quotes keep spaces; a backslash escapes the next character. */
export function tokenize(line: string): { tokens: string[] } | { error: string } {
  const tokens: string[] = [];
  let cur = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length && (line[i + 1] === '"' || line[i + 1] === "\\")) cur += line[++i]!;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i]!;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) tokens.push(cur);
      cur = "";
      inWord = false;
    } else {
      cur += ch;
      inWord = true;
    }
  }
  if (quote) return { error: "unclosed " + (quote === '"' ? "double" : "single") + " quote: add the closing " + quote };
  if (inWord) tokens.push(cur);
  return { tokens };
}

// ───────────────────────── suggestions ─────────────────────────

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/** The command closest to what was typed, if any is close enough to be a typo (or the typed text is a prefix of exactly one command). */
export function closestCommand(typed: string): string | undefined {
  const t = typed.toLowerCase();
  if (t === "") return undefined;
  const names = [...commandNames(), ...Object.keys(ALIASES)];
  const prefixed = names.filter((n) => n.startsWith(t));
  if (t.length >= 2 && prefixed.length === 1) return ALIASES[prefixed[0]!] ?? prefixed[0]!;
  if (prefixed.length > 1) return undefined; // "/re" could be /red or /resume: do not guess
  let best: { name: string; d: number } | undefined;
  for (const n of commandNames()) {
    const d = editDistance(t, n);
    if (!best || d < best.d) best = { name: n, d };
  }
  if (!best) return undefined;
  const limit = Math.max(1, Math.min(3, Math.floor(best.name.length / 3)));
  return best.d <= limit ? best.name : undefined;
}

function suggestionText(typed: string): string {
  const s = closestCommand(typed);
  return s ? " did you mean /" + s + "?" : "";
}

// ───────────────────────── arguments ─────────────────────────

interface Args {
  positionals: string[];
  flags: Map<string, string | true>;
}

function parseArgs(command: string, tokens: string[], flags: FlagSpec[]): Args | { error: string } {
  const positionals: string[] = [];
  const seen = new Map<string, string | true>();
  const known = flags.map((f) => "--" + f.name + (f.value ? " <" + f.value + ">" : ""));
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--") {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (!tok.startsWith("--") || tok.length === 2) {
      positionals.push(tok);
      continue;
    }
    const eq = tok.indexOf("=");
    const name = tok.slice(2, eq < 0 ? undefined : eq);
    const spec = flags.find((f) => f.name === name);
    if (!spec) {
      const hint = flags.length > 0 ? " (options: " + known.join(", ") + ")" : " (it takes no options)";
      return { error: "/" + command + ": unknown option --" + name + hint };
    }
    if (spec.value === undefined) {
      if (eq >= 0) return { error: "/" + command + ": --" + name + " does not take a value" };
      seen.set(name, true);
      continue;
    }
    let value: string | undefined;
    if (eq >= 0) value = tok.slice(eq + 1);
    else if (i + 1 < tokens.length) value = tokens[++i]!;
    if (value === undefined || value === "") return { error: "/" + command + ": --" + name + " needs a value: --" + name + " <" + spec.value + ">" };
    seen.set(name, value);
  }
  return { positionals, flags: seen };
}

const bool = (a: Args, name: string): boolean => a.flags.get(name) === true;
const str = (a: Args, name: string): string | undefined => {
  const v = a.flags.get(name);
  return typeof v === "string" ? v : undefined;
};

const err = (error: string): ParseResult => ({ ok: false, error });
const ok = (command: Command): ParseResult => ({ ok: true, command });

function expectNone(name: string, a: Args): ParseResult | undefined {
  if (a.positionals.length > 0) return err("/" + name + " takes no arguments (got " + a.positionals.map((p) => JSON.stringify(p)).join(" ") + "); usage: " + specOf(name)!.usage);
  return undefined;
}

/** Parses one line from the input bar. A line that does not start with "/" is a question for Savant. */
export function parseCommand(line: string): ParseResult {
  const trimmed = line.trim();
  if (trimmed === "") return ok({ kind: "empty" });
  if (!trimmed.startsWith("/")) return ok({ kind: "chat", text: trimmed });

  const tk = tokenize(trimmed);
  if ("error" in tk) return err(tk.error);
  const [head = "", ...rest] = tk.tokens;
  const typed = head.slice(1);
  if (typed === "") return err("type a command after the slash, e.g. /help");
  const name = ALIASES[typed.toLowerCase()] ?? typed.toLowerCase();
  const spec = specOf(name);
  if (!spec) return err("unknown command /" + typed + "." + suggestionText(typed) + " Type /help for the list.");

  const a = parseArgs(name, rest, spec.flags);
  if ("error" in a) return err(a.error);

  switch (name) {
    case "migrate": {
      if (a.positionals.length === 0) return err("/migrate needs a repo: " + spec.usage + " (a local folder or https://github.com/<owner>/<repo>)");
      if (a.positionals.length > 1) return err("/migrate takes one repo but got " + a.positionals.length + " (" + a.positionals.map((p) => JSON.stringify(p)).join(", ") + "); put paths with spaces in quotes: /migrate \"my repo\" --to go");
      const to = str(a, "to");
      if (to === undefined) return err("/migrate needs a target language: add --to <lang> (go, rust, typescript, python, …)");
      const framework = str(a, "framework");
      const worker = str(a, "worker");
      return ok({ kind: "migrate", input: a.positionals[0]!, to, ...(framework !== undefined ? { framework } : {}), ...(worker !== undefined ? { worker } : {}), review: bool(a, "review") });
    }
    case "open": {
      if (a.positionals.length !== 1) return err("/open needs a run id: " + spec.usage + " (/runs lists them)");
      return ok({ kind: "open", runId: a.positionals[0]! });
    }
    case "runs":
    case "cancel":
    case "status":
    case "quit": {
      const bad = expectNone(name, a);
      if (bad) return bad;
      return ok({ kind: name });
    }
    case "resume": {
      const bad = expectNone(name, a);
      if (bad) return bad;
      return ok({ kind: "resume", review: bool(a, "review") });
    }
    case "lift":
    case "red":
    case "lower":
    case "verify": {
      const bad = expectNone(name, a);
      if (bad) return bad;
      const cmd: Command = { kind: "stage", stage: name, force: bool(a, "force"), review: bool(a, "review"), looseErrors: bool(a, "loose-errors"), regenerateOracles: bool(a, "regenerate-oracles") };
      const c = str(a, "concurrency");
      if (c !== undefined) {
        const n = Number(c);
        if (!Number.isInteger(n) || n < 1) return err("/lower: --concurrency must be a whole number of at least 1 (got " + JSON.stringify(c) + ")");
        cmd.concurrency = n;
      }
      return ok(cmd);
    }
    case "replay": {
      if (a.positionals.length > 1) return err("/replay takes at most one speed: " + spec.usage);
      if (a.positionals.length === 0) return ok({ kind: "replay" });
      const speed = parseSpeed(a.positionals[0]!);
      if (speed === undefined) return err("/replay: speed must be 1, 5, 20 or instant (got " + JSON.stringify(a.positionals[0]) + ")");
      return ok({ kind: "replay", speed });
    }
    case "export": {
      if (a.positionals.length !== 1) return err("/export needs a folder: " + spec.usage);
      return ok({ kind: "export", dir: a.positionals[0]! });
    }
    case "diff":
    case "file": {
      if (a.positionals.length > 1) return err("/" + name + " takes one argument: " + spec.usage);
      const arg = a.positionals[0];
      return ok({ kind: name, ...(arg !== undefined ? { arg } : {}) });
    }
    case "help": {
      if (a.positionals.length > 1) return err("/help takes at most one command name: " + spec.usage);
      const topic = a.positionals[0];
      return ok({ kind: "help", ...(topic !== undefined ? { topic } : {}) });
    }
    default:
      return err("unknown command /" + typed + "." + suggestionText(typed));
  }
}
