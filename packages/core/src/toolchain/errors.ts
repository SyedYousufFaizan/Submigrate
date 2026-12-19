// Compile-error parsing and module mapping (SPEC §13.3).
import type { ModuleSpec } from "@submigrate/schemas";
import { getPreset } from "./presets";

export interface CompileError {
  file: string;
  line: number;
  col?: number;
  message: string;
}

const GO = /^(?:\.\/)?(\S+\.go):(\d+):(\d+):?\s*(.*)$/;
const RUST_LOC = /-->\s+(\S+\.rs):(\d+):(\d+)/;
const RUST_HEAD = /^(error|warning)(?:\[\w+\])?:\s*(.*)$/;
const TS = /^(\S+\.tsx?)\((\d+),(\d+)\):\s*(.*)$/;
const TS_PRETTY = /^(\S+\.tsx?):(\d+):(\d+)\s+-\s+(.*)$/;
const PY = /File "(.+?\.py)", line (\d+)/;
const GENERIC = /([\w./-]+\.\w+):(\d+)(?::(\d+))?:?\s*(.*)$/;

function norm(file: string): string {
  let f = file.trim();
  while (f.startsWith("./")) f = f.slice(2);
  return f;
}

function push(out: CompileError[], seen: Set<string>, e: CompileError): void {
  const key = e.file + ":" + e.line + ":" + (e.col ?? "") + ":" + e.message;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(e);
}

function parseGo(lines: string[]): CompileError[] {
  const out: CompileError[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const m = GO.exec(l.trim());
    if (m) push(out, seen, { file: norm(m[1]!), line: Number(m[2]), col: Number(m[3]), message: m[4]!.trim() });
  }
  return out;
}

function parseRust(lines: string[]): CompileError[] {
  const out: CompileError[] = [];
  const seen = new Set<string>();
  let head: { level: string; message: string } | null = null;
  for (const l of lines) {
    const h = RUST_HEAD.exec(l);
    if (h) {
      head = { level: h[1]!, message: h[2]!.trim() };
      continue;
    }
    const m = RUST_LOC.exec(l);
    if (m && head) {
      if (head.level === "error") push(out, seen, { file: norm(m[1]!), line: Number(m[2]), col: Number(m[3]), message: head.message });
      head = null; // only the primary location of each diagnostic
    }
  }
  return out;
}

function parseTs(lines: string[]): CompileError[] {
  const out: CompileError[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const m = TS.exec(l.trim()) ?? TS_PRETTY.exec(l.trim());
    if (m) push(out, seen, { file: norm(m[1]!), line: Number(m[2]), col: Number(m[3]), message: m[4]!.trim() });
  }
  return out;
}

function parsePython(lines: string[]): CompileError[] {
  const out: CompileError[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = PY.exec(lines[i]!);
    if (!m) continue;
    let message = "error";
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const t = lines[j]!.trim();
      if (/^\w*(Error|Exception)\b/.test(t)) {
        message = t;
        break;
      }
    }
    push(out, seen, { file: norm(m[1]!), line: Number(m[2]), message });
  }
  return out;
}

function parseGeneric(lines: string[]): CompileError[] {
  const out: CompileError[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const m = GENERIC.exec(l);
    if (!m) continue;
    const e: CompileError = { file: norm(m[1]!), line: Number(m[2]), message: (m[4] ?? "").trim() || l.trim() };
    if (m[3]) e.col = Number(m[3]);
    push(out, seen, e);
  }
  return out;
}

/** Pull file:line locations out of build output. Known languages first; generic pattern as fallback. */
export function parseCompileErrors(language: string, output: string): CompileError[] {
  const lines = output.split(/\r?\n/);
  const id = getPreset(language)?.id;
  let found: CompileError[] = [];
  if (id === "go") found = parseGo(lines);
  else if (id === "rust") found = parseRust(lines);
  else if (id === "typescript") found = parseTs(lines);
  else if (id === "python") found = parsePython(lines);
  return found.length > 0 ? found : parseGeneric(lines);
}

function matches(file: string, p: string): boolean {
  const a = norm(file);
  const b = norm(p);
  return a === b || a.endsWith("/" + b);
}

/**
 * Group errors by module (by targetPath, then testPath). Unmatched errors go under "other".
 * Only keys with at least one error are present.
 */
export function groupErrorsByModule(
  errors: CompileError[],
  modules: Pick<ModuleSpec, "id" | "targetPath" | "testPath">[],
): Record<string, CompileError[]> {
  const out: Record<string, CompileError[]> = {};
  for (const e of errors) {
    const mod =
      modules.find((m) => matches(e.file, m.targetPath)) ?? modules.find((m) => matches(e.file, m.testPath));
    const key = mod ? mod.id : "other";
    (out[key] ??= []).push(e);
  }
  return out;
}
