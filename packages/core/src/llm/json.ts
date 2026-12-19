// JSON extraction from a model answer (SPEC §14.3).
import type { ZodType } from "zod";

export class JsonExtractError extends Error {
  override name = "JsonExtractError";
}

const FENCE = /```json[^\S\n]*\n([\s\S]*?)\n?```/i;

function tryParse(s: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** First ```json fence; if none (or it does not parse), the text from the first "{" to the last "}". Throws JsonExtractError. */
export function extractJson(text: string): unknown {
  const errors: string[] = [];
  const fenced = FENCE.exec(text);
  if (fenced) {
    const r = tryParse(fenced[1]!);
    if (r.ok) return r.value;
    errors.push("the json code block is not valid JSON: " + r.error);
  }
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a >= 0 && b > a) {
    const r = tryParse(text.slice(a, b + 1));
    if (r.ok) return r.value;
    if (errors.length === 0) errors.push("the text between the first { and the last } is not valid JSON: " + r.error);
  }
  if (errors.length === 0) {
    errors.push(
      text.trim() === ""
        ? "the answer is empty (it may have been cut off by the output limit)"
        : "no JSON object found: expected one object inside a json code fence",
    );
  }
  throw new JsonExtractError(errors.join("; "));
}

/**
 * Remove null-valued keys (models write "field": null for "absent"); zod optional fields reject null.
 * Values under a key listed in `keep` are test data (e.g. a vector's "args") and are left exactly as they are.
 */
export function stripNulls(v: unknown, keep: ReadonlySet<string> = new Set(["args"])): unknown {
  if (Array.isArray(v)) return v.map((x) => stripNulls(x, keep));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (keep.has(k)) out[k] = val;
      else if (val !== null) out[k] = stripNulls(val, keep);
    }
    return out;
  }
  return v;
}

export type JsonResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/** Readable zod issues: "modules.0.id: Invalid string". */
export function zodErrors(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>, max = 25): string[] {
  const lines = issues.slice(0, max).map((i) => (i.path.length ? i.path.map(String).join(".") : "(root)") + ": " + i.message);
  if (issues.length > max) lines.push("… and " + (issues.length - max) + " more");
  return lines;
}

/** extractJson + zod validation. Never throws; errors are human-readable lines for the repair prompt. */
export function parseJsonWith<T>(text: string, schema: ZodType<T>, opts: { stripNulls?: boolean } = {}): JsonResult<T> {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
  }
  const r = schema.safeParse(opts.stripNulls === false ? raw : stripNulls(raw));
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, errors: zodErrors(r.error.issues) };
}
