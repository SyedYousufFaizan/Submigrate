/** @jsxImportSource @opentui/react */
// Side panel: every module with a status icon and its test counts; ↑↓ moves the selection while it has focus.
import { moduleDetail, moduleRows, type Layout } from "../model";
import type { Snapshot } from "../store";
import type { Palette } from "../theme";
import { SegRow } from "./seg-row";

/** Rows kept under the list for the selected module's details (a rule plus two lines), when the panel is tall enough. */
const DETAIL_ROWS = 3;
const DETAIL_MIN_PANEL_ROWS = 10;

export function ModuleList({ snap, layout, palette }: { snap: Snapshot; layout: Layout; palette: Palette }) {
  const focused = snap.ui.focus === "modules";
  const hasModules = Object.keys(snap.view.modules).length > 0;
  const withDetail = hasModules && layout.sideRows >= DETAIL_MIN_PANEL_ROWS;
  const listRows = layout.sideRows - (withDetail ? DETAIL_ROWS : 0);
  const list = moduleRows(snap, listRows, layout.sideCols);
  const detail = withDetail ? moduleDetail(snap, layout.sideCols) : [];
  return (
    <box
      border
      borderStyle="rounded"
      title={" MODULES" + (list.total > 0 ? " " + (list.selectedIndex + 1) + "/" + list.total : "") + " "}
      borderColor={focused ? palette.borderFocus : palette.border}
      style={{ flexDirection: "column", width: layout.sideWidth, height: layout.bodyHeight, paddingLeft: 1, paddingRight: 1 }}
    >
      {!hasModules ? (
        <text fg={palette.dim} wrapMode="none">
          no modules yet
        </text>
      ) : (
        <>
          <box style={{ flexDirection: "column", height: listRows, flexShrink: 0 }}>
            {list.rows.map((r) => (
              <SegRow key={r.id} segs={r.segs} palette={palette} inverse={focused && r.selected} />
            ))}
          </box>
          {withDetail ? (
            <box style={{ flexDirection: "column", height: DETAIL_ROWS, flexShrink: 0 }}>
              <text fg={palette.border} wrapMode="none">
                {"─".repeat(layout.sideCols)}
              </text>
              {detail.map((line, i) => (
                <text key={i} fg={i === 0 ? palette.text : palette.dim} wrapMode="none">
                  {line}
                </text>
              ))}
            </box>
          ) : null}
        </>
      )}
    </box>
  );
}
