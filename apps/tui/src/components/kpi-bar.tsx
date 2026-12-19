/** @jsxImportSource @opentui/react */
// Second row: tests (with a progress bar), fixtures, parity, speedup. "—" until a number exists.
import { kpiSegs } from "../model";
import type { Snapshot } from "../store";
import type { Palette } from "../theme";
import { SegRow } from "./seg-row";

export function KpiBar({ snap, width, palette }: { snap: Snapshot; width: number; palette: Palette }) {
  return <SegRow segs={kpiSegs(snap, width)} palette={palette} />;
}
