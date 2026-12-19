/** @jsxImportSource @opentui/react */
// The cost guard's question. It takes the place of the feed (same box) until it is answered: y / Enter or n / Esc.
import { dialogLines, type Layout } from "../model";
import type { DialogState } from "../store";
import type { Palette } from "../theme";

export function ConfirmDialog({ dialog, layout, palette }: { dialog: DialogState; layout: Layout; palette: Palette }) {
  const lines = dialogLines(dialog, layout.feedCols, layout.feedRows);
  return (
    <box
      border
      borderStyle="rounded"
      title=" CONFIRM "
      borderColor={palette.warn}
      style={{ flexDirection: "column", width: layout.feedWidth, height: layout.bodyHeight, paddingLeft: 1, paddingRight: 1 }}
    >
      {lines.map((l, i) => (
        <text key={i} fg={palette[l.tone]} wrapMode="none" style={{ height: 1, flexShrink: 0 }}>
          {l.text}
        </text>
      ))}
    </box>
  );
}
