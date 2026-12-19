// Compare one source and one target oracle result (SPEC §13.5).
import type { OracleResult } from "@submigrate/schemas";

export const MAX_DIFF_ENTRIES = 20;

export interface CompareOptions {
  /** Both sides failing counts as a match even when the error categories differ. */
  looseErrors?: boolean;
}

export interface Comparison {
  equal: boolean;
  /** JSON paths with both values, at most MAX_DIFF_ENTRIES. */
  diff: string[];
}

const show = (v: unknown): string => {
  const s = v === undefined ? "undefined" : JSON.stringify(v) ?? String(v);
  return s.length > 200 ? s.slice(0, 200) + "…" : s;
};

/** Numbers: equal when both are equal integers, or within 1e-9 relative tolerance. */
export function numbersEqual(a: number, b: number): boolean {
  if (Number.isInteger(a) && Number.isInteger(b)) return a === b;
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

function kind(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/** Canonical deep comparison; pushes "path: source=… target=…" lines into diff (capped). Returns true when equal. */
export function deepCompare(a: unknown, b: unknown, path: string, diff: string[]): boolean {
  const push = (): false => {
    if (diff.length < MAX_DIFF_ENTRIES) diff.push(path + ": source=" + show(a) + " target=" + show(b));
    return false;
  };
  const ka = kind(a);
  const kb = kind(b);
  if (ka !== kb) return push();
  switch (ka) {
    case "null":
      return true;
    case "number":
      return numbersEqual(a as number, b as number) || push();
    case "array": {
      const x = a as unknown[];
      const y = b as unknown[];
      let ok = true;
      if (x.length !== y.length) {
        if (diff.length < MAX_DIFF_ENTRIES) diff.push(path + ".length: source=" + x.length + " target=" + y.length);
        ok = false;
      }
      const n = Math.min(x.length, y.length);
      for (let i = 0; i < n; i++) if (!deepCompare(x[i], y[i], path + "[" + i + "]", diff)) ok = false;
      return ok;
    }
    case "object": {
      const x = a as Record<string, unknown>;
      const y = b as Record<string, unknown>;
      let ok = true;
      const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort();
      for (const k of keys) {
        const p = /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? path + "." + k : path + "[" + JSON.stringify(k) + "]";
        if (!(k in x) || !(k in y)) {
          if (diff.length < MAX_DIFF_ENTRIES) diff.push(p + ": source=" + (k in x ? show(x[k]) : "(missing)") + " target=" + (k in y ? show(y[k]) : "(missing)"));
          ok = false;
          continue;
        }
        if (!deepCompare(x[k], y[k], p, diff)) ok = false;
      }
      return ok;
    }
    default:
      return a === b || push();
  }
}

export function compareResults(source: OracleResult, target: OracleResult, o: CompareOptions = {}): Comparison {
  const diff: string[] = [];
  if (source.ok !== target.ok) {
    const desc = (r: OracleResult): string => (r.ok ? "ok " + show(r.value ?? null) : "error " + (r.errorCategory ?? "?") + (r.errorMessage ? " (" + show(r.errorMessage) + ")" : ""));
    diff.push("$: source=" + desc(source) + " target=" + desc(target));
    return { equal: false, diff };
  }
  if (!source.ok) {
    if (o.looseErrors || (source.errorCategory ?? "") === (target.errorCategory ?? "")) return { equal: true, diff };
    diff.push("$.errorCategory: source=" + show(source.errorCategory) + " target=" + show(target.errorCategory));
    return { equal: false, diff };
  }
  const equal = deepCompare(source.value ?? null, target.value ?? null, "$", diff);
  return { equal, diff };
}
