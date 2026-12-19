/** @jsxImportSource @opentui/react */
// The event feed: one line per important event (the CLI's terminalLine() text). Sticks to the newest line
// until the reader scrolls up; then it holds their place.
import { feedEntries, moduleSummary, visibleFeed, type Layout } from "../model";
import type { Snapshot } from "../store";
import type { Palette } from "../theme";

export function Feed({ snap, layout, palette }: { snap: Snapshot; layout: Layout; palette: Palette }) {
  const focused = snap.ui.focus === "feed";
  const { lines, offset } = visibleFeed(feedEntries(snap.view, snap.notes, layout.feedCols), snap.ui.feedOffset, layout.feedRows, layout.feedCols);
  let title = " FEED ";
  if (offset > 0) title = " FEED · scrolled up " + offset + " · End to follow ";
  else if (!layout.showSide) {
    const summary = moduleSummary(snap.view);
    if (summary) title = " FEED · modules " + summary + " ";
  }
  return (
    <box
      border
      borderStyle="rounded"
      title={title}
      borderColor={focused ? palette.borderFocus : palette.border}
      style={{ flexDirection: "column", width: layout.feedWidth, height: layout.bodyHeight, paddingLeft: 1, paddingRight: 1 }}
    >
      {lines.length === 0 ? (
        <text fg={palette.dim} wrapMode="none">
          waiting for events…
        </text>
      ) : (
        lines.map((l) => (
          <text key={l.key} fg={palette[l.tone]} wrapMode="none" style={{ height: 1, flexShrink: 0 }}>
            {l.text}
          </text>
        ))
      )}
    </box>
  );
}
