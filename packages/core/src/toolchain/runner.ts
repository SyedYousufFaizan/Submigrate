// Runs a toolchain in a workspace (SPEC §11.3, §13.2). Every command is announced via hooks.onCommand before it runs.
import fs from "node:fs";
import path from "node:path";
import { OracleOutput, type OracleInput, type ParsedTestRun, type ToolchainSpec } from "@submigrate/schemas";
import type { Config } from "../config";
import { runCmd, tail, type RunCmdResult } from "../util/proc";
import { isInside, safeJoin, UnsafePathError } from "../util/paths";
import { parseCompileErrors, type CompileError } from "./errors";
import { parseTestOutput } from "./parsers/index";
import type { Preset } from "./presets";

export interface RunnerHooks {
  /** Called with the exact command string right before it runs (print it: SPEC §13.2, §18). */
  onCommand?: (cmd: string) => void;
  /** Cancels the run: a running command is killed (its result reads as failed), and no new command starts. */
  signal?: AbortSignal;
}

export interface BuildResult {
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  errors: CompileError[];
  timedOut?: boolean;
}

export type TestRunResult = ParsedTestRun & { exitCode: number | null; durationMs: number; output: string; timedOut?: boolean };

export interface SetupResult {
  ok: boolean;
  durationMs: number;
  output: string;
  failedCmd?: string;
}

export interface OracleRunResult {
  output: OracleOutput | null;
  raw: string;
  stderr: string;
  exitCode: number | null;
  durationMs?: number;
  error?: string;
}

const OUTPUT_TAIL = 64 * 1024;

function combine(r: { stdout: string; stderr: string }): string {
  if (!r.stderr) return r.stdout;
  if (!r.stdout) return r.stderr;
  return r.stdout.replace(/\n?$/, "\n") + r.stderr;
}

/** Write a file under root, refusing paths or symlinks that escape it (SPEC §18). */
export function safeWriteFile(root: string, rel: string, content: string): string {
  const full = safeJoin(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const realRoot = fs.realpathSync(root);
  const realParent = fs.realpathSync(path.dirname(full));
  if (!isInside(realRoot, realParent)) throw new UnsafePathError("path escapes root through a symlink: " + rel);
  try {
    if (fs.lstatSync(full).isSymbolicLink()) throw new UnsafePathError("refusing to write through a symlink: " + rel);
  } catch (e) {
    if (e instanceof UnsafePathError) throw e;
  }
  fs.writeFileSync(full, content);
  return full;
}

export class ToolchainRunner {
  readonly allowedRoot: string;

  constructor(
    readonly spec: ToolchainSpec,
    readonly workspaceDir: string,
    readonly limits: Config["limits"],
    private readonly hooks: RunnerHooks = {},
    /** Commands may only run inside this folder. Default: the workspace's parent (the run folder). */
    allowedRoot?: string,
  ) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.allowedRoot = path.resolve(allowedRoot ?? path.dirname(this.workspaceDir));
  }

  /** Write spec.manifestFiles into the workspace (mkdir -p). Returns the relative paths written. */
  async writeManifests(): Promise<string[]> {
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    const written: string[] = [];
    for (const [rel, content] of Object.entries(this.spec.manifestFiles)) {
      safeWriteFile(this.workspaceDir, rel, content);
      written.push(rel);
    }
    return written;
  }

  /** Write the preset's fixed helper file (Go: submigrate_guard_test.go). Returns its relative path, or null if none. */
  async writeGuard(preset: Preset | undefined, packageName: string): Promise<string | null> {
    if (!preset?.guardFile) return null;
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    safeWriteFile(this.workspaceDir, preset.guardFile.path, preset.guardFile.content(packageName));
    return preset.guardFile.path;
  }

  private async exec(
    cmd: string,
    timeoutMs: number,
    opts: { cwd?: string; env?: Record<string, string>; stdin?: string } = {},
  ): Promise<RunCmdResult | { error: string; durationMs: number }> {
    this.hooks.onCommand?.(cmd);
    const started = Date.now();
    try {
      const runOpts: Parameters<typeof runCmd>[1] = { cwd: opts.cwd ?? this.workspaceDir, timeoutMs, allowedRoot: this.allowedRoot };
      if (opts.env) runOpts.env = opts.env;
      if (opts.stdin !== undefined) runOpts.stdin = opts.stdin;
      if (this.hooks.signal) runOpts.signal = this.hooks.signal;
      return await runCmd(cmd, runOpts);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e), durationMs: Date.now() - started };
    }
  }

  /** Run setupCmds in order (e.g. "bun install"); stops at the first failure. */
  async setup(): Promise<SetupResult> {
    let durationMs = 0;
    const outputs: string[] = [];
    for (const cmd of this.spec.setupCmds) {
      const r = await this.exec(cmd, Math.max(this.limits.testTimeoutMs, this.limits.buildTimeoutMs));
      durationMs += r.durationMs;
      if ("error" in r) return { ok: false, durationMs, output: tail(outputs.concat(r.error).join("\n"), OUTPUT_TAIL), failedCmd: cmd };
      outputs.push(combine(r));
      if (r.exitCode !== 0 || r.timedOut) {
        if (r.timedOut) outputs.push("[timed out after " + this.limits.testTimeoutMs + " ms]");
        return { ok: false, durationMs, output: tail(outputs.join("\n"), OUTPUT_TAIL), failedCmd: cmd };
      }
    }
    return { ok: true, durationMs, output: tail(outputs.join("\n"), OUTPUT_TAIL) };
  }

  /** Compile code and tests without running tests (spec.buildCmd). */
  async build(): Promise<BuildResult> {
    const r = await this.exec(this.spec.buildCmd, this.limits.buildTimeoutMs);
    if ("error" in r) return { ok: false, exitCode: null, durationMs: r.durationMs, output: r.error, errors: [] };
    let output = combine(r);
    if (r.timedOut) output += "\n[timed out after " + this.limits.buildTimeoutMs + " ms]";
    const ok = r.exitCode === 0 && !r.timedOut;
    const errors = ok ? [] : parseCompileErrors(this.spec.preset ?? this.spec.language, output);
    return { ok, exitCode: r.exitCode, durationMs: r.durationMs, output: tail(output, OUTPUT_TAIL), errors, timedOut: r.timedOut };
  }

  /** Run the tests (spec.testCmd) and parse them with spec.testParser. */
  async test(): Promise<TestRunResult> {
    const r = await this.exec(this.spec.testCmd, this.limits.testTimeoutMs);
    if ("error" in r) {
      return { total: 0, passed: 0, failed: 0, skipped: 0, buildFailed: true, tests: [], exitCode: null, durationMs: r.durationMs, output: r.error };
    }
    const parsed = parseTestOutput(this.spec.testParser, r.stdout, r.stderr, r.exitCode);
    let output = combine(r);
    if (r.timedOut) output += "\n[timed out after " + this.limits.testTimeoutMs + " ms]";
    return { ...parsed, exitCode: r.exitCode, durationMs: r.durationMs, output: tail(output, OUTPUT_TAIL), timedOut: r.timedOut };
  }

  /** Run an oracle program: OracleInput JSON on stdin, one OracleOutput JSON object on stdout. */
  async runOracle(
    cmd: string,
    input: OracleInput,
    opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<OracleRunResult> {
    const timeoutMs = opts.timeoutMs ?? this.limits.oracleTimeoutMs;
    const execOpts: { cwd?: string; env?: Record<string, string>; stdin: string } = { stdin: JSON.stringify(input) };
    if (opts.cwd) execOpts.cwd = opts.cwd;
    if (opts.env) execOpts.env = opts.env;
    const r = await this.exec(cmd, timeoutMs, execOpts);
    if ("error" in r) return { output: null, raw: "", stderr: "", exitCode: null, durationMs: r.durationMs, error: r.error };
    const base = { raw: tail(r.stdout, OUTPUT_TAIL), stderr: tail(r.stderr, 16 * 1024), exitCode: r.exitCode, durationMs: r.durationMs };
    if (r.timedOut) return { ...base, output: null, error: "oracle timed out after " + timeoutMs + " ms" };
    const json = parseJsonObject(r.stdout);
    if (json === undefined) {
      const why = r.exitCode !== 0 ? "oracle exited with code " + r.exitCode : "oracle stdout is not one JSON object";
      return { ...base, output: null, error: why + (r.stderr.trim() ? ": " + tail(r.stderr.trim(), 2000) : "") };
    }
    const parsed = OracleOutput.safeParse(json);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 5).map((i) => (i.path.join(".") || "(root)") + ": " + i.message);
      return { ...base, output: null, error: "oracle output does not match the schema: " + issues.join("; ") };
    }
    return { ...base, output: parsed.data };
  }
}

/** Parse stdout as one JSON object; tolerate noise around it (first "{" … last "}"). */
export function parseJsonObject(stdout: string): unknown {
  const s = stdout.trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return undefined;
    try {
      return JSON.parse(s.slice(a, b + 1));
    } catch {
      return undefined;
    }
  }
}
