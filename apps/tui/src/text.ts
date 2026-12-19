// Tiny text helpers shared by the view models: colored segments, clipping, one-row layout. Plain TS, no OpenTUI.

/** A color role, not a color: the palette (theme.ts) turns it into a real color for dark or light terminals. */
export type Tone = "text" | "dim" | "accent" | "ok" | "warn" | "err" | "info";

export interface Seg {
  t: string;
  tone?: Tone;
  bold?: boolean;
}

export const seg = (t: string, tone?: Tone, bold?: boolean): Seg => {
  const s: Seg = { t };
  if (tone !== undefined) s.tone = tone;
  if (bold) s.bold = true;
  return s;
};

export const segsText = (segs: Seg[]): string => segs.map((s) => s.t).join("");
export const segsLen = (segs: Seg[]): number => segs.reduce((n, s) => n + s.t.length, 0);

/** Cuts text to at most max characters, ending in an ellipsis when something was removed. */
export function clipText(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  return max === 1 ? "…" : text.slice(0, max - 1) + "…";
}

/** Cuts a row of segments to at most max characters (ellipsis on the last kept piece). */
export function clipSegs(segs: Seg[], max: number): Seg[] {
  if (segsLen(segs) <= max) return segs;
  const out: Seg[] = [];
  let left = max;
  for (const s of segs) {
    if (left <= 0) break;
    if (s.t.length <= left) {
      out.push(s);
      left -= s.t.length;
    } else {
      out.push({ ...s, t: clipText(s.t, left) });
      left = 0;
    }
  }
  return out;
}

/** One row of exactly `width` characters: left part, spaces, right part. The left part gives way when it does not fit. */
export function fitRow(left: Seg[], right: Seg[], width: number): Seg[] {
  const rw = segsLen(right);
  const lw = segsLen(left);
  if (lw + rw + 1 <= width) return [...left, { t: " ".repeat(width - lw - rw) }, ...right];
  const room = width - rw - 2;
  if (room >= 12) {
    const l = clipSegs(left, room);
    return [...l, { t: " ".repeat(width - segsLen(l) - rw) }, ...right];
  }
  return clipSegs(left, width);
}

export const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
