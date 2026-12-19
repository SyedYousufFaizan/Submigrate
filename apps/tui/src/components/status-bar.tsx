/** @jsxImportSource @opentui/react */
// Two rows at the bottom: replay status (speed, paused, events fed so far) and key hints.
import { hintLine, statusSegs } from "../model";
import type { Snapshot } from "../store";
import type { Palette } from "../theme";
import { SegRow } from "./seg-row";

export function StatusBar({ snap, width, palette }: { snap: Snapshot; width: number; palette: Palette }) {
  return <SegRow segs={statusSegs(snap, width)} palette={palette} />;
}

export function Footer({ snap, width, palette }: { snap: Snapshot; width: number; palette: Palette }) {
  return (
    <text fg={palette.dim} wrapMode="none" style={{ height: 1, flexShrink: 0 }}>
      {hintLine(snap, width)}
    </text>
  );
}
