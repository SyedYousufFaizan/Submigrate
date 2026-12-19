// Safe command runner (SPEC §11.3): no shell, allowlisted binaries, minimal env, timeouts.
import { spawn } from "node:child_process";
import path from "node:path";
import { isInside } from "./paths";
import { RunCancelledError } from "./cancel";

export const ALLOWED_BINARIES: ReadonlySet<string> = new Set([
  "go", "cargo", "rustc", "rustup", "node", "bun", "bunx", "npm", "npx", "pnpm", "deno", "python3", "python", "uv", "pytest",
  "java", "javac", "gradle", "mvn", "dotnet", "ruby", "bundle", "elixir", "mix", "zig", "swift", "kotlinc",
  "clang", "clang++", "gcc", "g++", "make", "git",
]);

const PASS_ENV = [
  "PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER", "GOPATH", "GOCACHE", "GOMODCACHE", "GOROOT", "CARGO_HOME", "RUSTUP_HOME",
];

export class CommandRejectedError extends Error {
  override name = "CommandRejectedError";
}

/** Split a command string into argv. Quotes group words. Unquoted shell syntax is rejected. */
export function splitCommand(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inTok = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inTok = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (inTok) {
        out.push(cur);
        cur = "";
        inTok = false;
      }
      continue;
    }
    if ("|<>;&`".includes(c) || (c === "$" && cmd[i + 1] === "(")) {
      throw new CommandRejectedError("shell syntax is not allowed in commands: '" + c + "' in: " + cmd);
    }
    if (c === "\\" && i + 1 < cmd.length) {
      cur += cmd[++i];
      inTok = true;
      continue;
    }
    cur += c;
    inTok = true;
  }
  if (quote) throw new CommandRejectedError("unterminated quote in: " + cmd);
  if (inTok) out.push(cur);
  if (out.length === 0) throw new CommandRejectedError("empty command");
  return out;
}

/** Minimal child environment: a few safe variables from the parent, never API keys. */
export function minimalEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  env.NO_COLOR = "1";
  env.CARGO_TERM_COLOR = "never";
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (/KEY|TOKEN|SECRET|PASSWORD/i.test(k)) continue;
      env[k] = v;
    }
  }
  return env;
}

export interface RunCmdOptions {
  cwd: string;
  timeoutMs: number;
  env?: Record<string, string>;
  stdin?: string;
  /** If set, cwd must be inside this folder. */
  allowedRoot?: string;
  /** Max bytes kept per stream (head is kept). Default 32 MiB. */
  maxOutputBytes?: number;
  /** Abort: kills the whole process group, like a timeout. An already aborted signal throws RunCancelledError without starting anything. */
  signal?: AbortSignal;
}

export interface RunCmdResult {
  argv: string[];
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
  /** Set when the process was killed because opts.signal aborted. */
  cancelled?: true;
}

export async function runCmd(cmd: string | string[], opts: RunCmdOptions): Promise<RunCmdResult> {
  const argv = Array.isArray(cmd) ? [...cmd] : splitCommand(cmd);
  const bin = argv[0];
  if (!bin || bin.includes("/") || !ALLOWED_BINARIES.has(bin)) {
    throw new CommandRejectedError("program not allowed: " + String(bin));
  }
  const cwd = path.resolve(opts.cwd);
  if (opts.allowedRoot && !isInside(opts.allowedRoot, cwd)) {
    throw new CommandRejectedError("working directory outside the allowed root: " + cwd);
  }
  const max = opts.maxOutputBytes ?? 32 * 1024 * 1024;
  if (opts.signal?.aborted) throw new RunCancelledError();
  const started = performance.now();

  return await new Promise<RunCmdResult>((resolve, reject) => {
    const child = spawn(bin, argv.slice(1), { cwd, env: minimalEnv(opts.env), detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    child.stdout.on("data", (b: Buffer) => {
      if (outLen < max) {
        out.push(b);
        outLen += b.length;
      } else truncated = true;
    });
    child.stderr.on("data", (b: Buffer) => {
      if (errLen < max) {
        err.push(b);
        errLen += b.length;
      } else truncated = true;
    });
    let timedOut = false;
    let cancelled = false;
    const killGroup = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, opts.timeoutMs);
    const onAbort = (): void => {
      cancelled = true;
      killGroup();
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(new Error("failed to start " + bin + ": " + e.message));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        argv,
        exitCode: code,
        signal: signal ?? null,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        durationMs: Math.round(performance.now() - started),
        timedOut,
        truncated,
        ...(cancelled ? { cancelled: true as const } : {}),
      });
    });
    child.stdin.on("error", () => {});
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

/** Last n bytes-ish (characters) of a string, for events and UI. */
export function tail(s: string, n = 64 * 1024): string {
  return s.length <= n ? s : s.slice(s.length - n);
}
