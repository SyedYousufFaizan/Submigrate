/** @jsxImportSource @opentui/react */
// Draws a row of colored segments (see ../text.ts) as one line of text.
import { TextAttributes } from "@opentui/core";
import type { Palette } from "../theme";
import type { Seg } from "../text";

export interface SegRowProps {
  segs: Seg[];
  palette: Palette;
  inverse?: boolean;
}

export function SegRow({ segs, palette, inverse }: SegRowProps) {
  return (
    <text fg={palette.text} wrapMode="none" attributes={inverse ? TextAttributes.INVERSE : 0} style={{ height: 1, flexShrink: 0 }}>
      {segs.map((s, i) => (
        <span key={i} fg={palette[s.tone ?? "text"]} attributes={s.bold ? TextAttributes.BOLD : 0}>
          {s.t}
        </span>
      ))}
    </text>
  );
}
