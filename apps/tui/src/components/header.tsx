/** @jsxImportSource @opentui/react */
// Top row: pair, stage and wave on the left; Savant cost, warm cache hit and working time on the right.
import { headerSegs } from "../model";
import type { Snapshot } from "../store";
import type { Palette } from "../theme";
import { SegRow } from "./seg-row";

export function Header({ snap, width, palette }: { snap: Snapshot; width: number; palette: Palette }) {
  return <SegRow segs={headerSegs(snap, width)} palette={palette} />;
}
