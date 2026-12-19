/** @jsxImportSource @opentui/react */
// The screen: with a store it is the run viewer (header, KPI bar, feed, module list, status and key hints);
// without one it is a small start screen.
import { CliRenderEvents } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Feed } from "./components/feed";
import { Header } from "./components/header";
import { KpiBar } from "./components/kpi-bar";
import { ModuleList } from "./components/module-list";
import { Footer, StatusBar } from "./components/status-bar";
import { computeLayout, MIN_HEIGHT, MIN_WIDTH } from "./model";
import type { ReplayControls } from "./replay";
import { SPEEDS, type TuiStore } from "./store";
import { paletteFor, type ThemeName } from "./theme";

export const NO_RUN_MESSAGE = "no run selected; use submigrate tui <runId> --replay";

export interface AppProps {
  version: string;
  onQuit: () => void;
  /** The run to show. Without it the app shows the start screen. */
  store?: TuiStore;
  /** Present while a replay is running: space and 1-4 control it. */
  replay?: ReplayControls;
  /** Start screen text when there is no run. */
  message?: string;
}

export function App(props: AppProps) {
  if (props.store) return <RunScreen store={props.store} {...(props.replay ? { replay: props.replay } : {})} onQuit={props.onQuit} />;
  return <StartScreen version={props.version} message={props.message ?? NO_RUN_MESSAGE} onQuit={props.onQuit} />;
}

/** The terminal's light/dark mode as OpenTUI learns it (null until the terminal answers). */
function useThemeMode(): ThemeName | null {
  const renderer = useRenderer();
  const [mode, setMode] = useState<ThemeName | null>(renderer.themeMode);
  useEffect(() => {
    const onMode = (m: ThemeName) => setMode(m);
    renderer.on(CliRenderEvents.THEME_MODE, onMode);
    setMode(renderer.themeMode);
    return () => {
      renderer.off(CliRenderEvents.THEME_MODE, onMode);
    };
  }, [renderer]);
  return mode;
}

function StartScreen({ version, message, onQuit }: { version: string; message: string; onQuit: () => void }) {
  const palette = paletteFor(useThemeMode());
  useKeyboard((key) => {
    if (key.name === "q" || key.name === "escape" || (key.ctrl && key.name === "c")) onQuit();
  });
  return (
    <box style={{ flexDirection: "column", flexGrow: 1, justifyContent: "center", alignItems: "center" }}>
      <box title=" SubMigrate " border borderStyle="rounded" borderColor={palette.border} style={{ flexDirection: "column", paddingLeft: 2, paddingRight: 2, width: 60 }}>
        <text fg={palette.accent}>SubMigrate</text>
        <text fg={palette.text}>Migrate a codebase to another language, verified.</text>
        <text fg={palette.dim}>terminal app · v{version}</text>
        <text fg={palette.text}>{message}</text>
        <text fg={palette.dim}>press q to quit</text>
      </box>
    </box>
  );
}

function RunScreen({ store, replay, onQuit }: { store: TuiStore; replay?: ReplayControls; onQuit: () => void }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { width, height } = useTerminalDimensions();
  const palette = paletteFor(useThemeMode());
  const layout = computeLayout(width, height);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  useKeyboard((key) => {
    if (key.name === "q" || (key.ctrl && key.name === "c")) return onQuit();
    const l = layoutRef.current;
    if (key.name === "tab") return store.cycleFocus(l.showSide);
    if (key.ctrl || key.meta) return;
    if (key.name === "space") return replay?.toggle();
    const n = Number(key.name);
    if (Number.isInteger(n) && n >= 1 && n <= SPEEDS.length) return replay?.setSpeed(SPEEDS[n - 1] as (typeof SPEEDS)[number]);
    const focus = store.getSnapshot().ui.focus;
    if (focus === "modules") {
      if (key.name === "up") store.moveSelection(-1);
      else if (key.name === "down") store.moveSelection(1);
      else if (key.name === "home") store.moveSelection(-1e9);
      else if (key.name === "end") store.moveSelection(1e9);
      return;
    }
    const page = Math.max(1, l.feedRows - 1);
    if (key.name === "up") store.scrollFeed(1, l.feedRows);
    else if (key.name === "down") store.scrollFeed(-1, l.feedRows);
    else if (key.name === "pageup") store.scrollFeed(page, l.feedRows);
    else if (key.name === "pagedown") store.scrollFeed(-page, l.feedRows);
    else if (key.name === "home") store.feedToTop(l.feedRows);
    else if (key.name === "end") store.followFeed();
  });

  if (layout.tooSmall) {
    return (
      <box style={{ flexGrow: 1, justifyContent: "center", alignItems: "center" }}>
        <text fg={palette.warn}>{"terminal too small: need " + MIN_WIDTH + "×" + MIN_HEIGHT + " (80×24 recommended)"}</text>
      </box>
    );
  }
  return (
    <box style={{ flexDirection: "column", flexGrow: 1 }}>
      <Header snap={snap} width={width} palette={palette} />
      <KpiBar snap={snap} width={width} palette={palette} />
      <box style={{ flexDirection: "row", height: layout.bodyHeight, flexShrink: 0 }}>
        <Feed snap={snap} layout={layout} palette={palette} />
        {layout.showSide ? <ModuleList snap={snap} layout={layout} palette={palette} /> : null}
      </box>
      <StatusBar snap={snap} width={width} palette={palette} />
      <Footer snap={snap} width={width} palette={palette} />
    </box>
  );
}
