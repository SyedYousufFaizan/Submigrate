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

/** Breaks text into lines of at most `width` characters, at spaces where it can (a word longer than a line is cut). */
export function wrapText(text: string, width: number): string[] {
  if (width <= 0) return [];
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > width) {
        if (line !== "") {
          out.push(line);
          line = "";
        }
        out.push(w.slice(0, width));
        w = w.slice(width);
      }
      if (line === "") line = w;
      else if (line.length + 1 + w.length <= width) line += " " + w;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Breaks one line into lines of at most `width` characters, at a space where it can, keeping its indentation (the lines after
 * the first are indented two more). Spacing inside the line is kept, so aligned tables stay aligned until a line has to break.
 */
export function wrapLine(text: string, width: number): string[] {
  if (width <= 0) return [text];
  if (text.length <= width) return [text];
  const indent = /^ */.exec(text)![0].length;
  const pad = " ".repeat(Math.min(indent + 2, Math.max(0, Math.floor(width / 2))));
  const out: string[] = [];
  let rest = text;
  let minCut = indent;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(" ", width);
    if (cut <= minCut) cut = width; // no space to break at: cut the word
    out.push(rest.slice(0, cut).trimEnd());
    rest = pad + rest.slice(cut).trimStart();
    minCut = pad.length;
  }
  out.push(rest);
  return out;
}
