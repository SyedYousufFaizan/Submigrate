/** @jsxImportSource @opentui/react */
// The screen: with a store it is the run viewer (header, KPI bar, feed, module list, status and key hints); with a
// controller it also has the input bar and the cost question, and the keys that drive the app. Without either it is a small start screen.
import { CliRenderEvents } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ConfirmDialog } from "./components/confirm-dialog";
import { Feed } from "./components/feed";
import { Header } from "./components/header";
import { InputBar } from "./components/input-bar";
import { KpiBar } from "./components/kpi-bar";
import { ModuleList } from "./components/module-list";
import { Footer, StatusBar } from "./components/status-bar";
import type { Controller } from "./controller";
import { InputModel } from "./input-model";
import { createCtrlC } from "./keys";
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
  /** Present while a replay is running: space and 1-4 control it. (With a controller, the controller's replay is used.) */
  replay?: ReplayControls;
  /** Makes it the interactive app: input bar, commands, cost question. It owns the store. */
  controller?: Controller;
  /** The input bar's text and history (tests pass their own). */
  input?: InputModel;
  /** Milliseconds since the epoch, for the Ctrl-C double press (tests move time by hand). */
  now?: () => number;
  /** Start screen text when there is no run. */
  message?: string;
}

export function App(props: AppProps) {
  if (props.controller) {
    return <RunScreen store={props.controller.store} controller={props.controller} {...(props.input ? { input: props.input } : {})} {...(props.now ? { now: props.now } : {})} onQuit={props.onQuit} />;
  }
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

function RunScreen({ store, replay, controller, input, now, onQuit }: { store: TuiStore; replay?: ReplayControls; controller?: Controller; input?: InputModel; now?: () => number; onQuit: () => void }) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { width, height } = useTerminalDimensions();
  const palette = paletteFor(useThemeMode());
  const layout = computeLayout(width, height, { input: controller !== undefined });
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // The app's own lines wrap to the feed's width, so the store needs to know it (for scrolling).
  useEffect(() => {
    store.setFeedCols(layout.feedCols);
  }, [store, layout.feedCols]);
  const model = useMemo(() => input ?? new InputModel(), [input]);
  const ctrlC = useMemo(
    () =>
      createCtrlC({
        isBusy: () => controller?.isBusy() ?? false,
        cancel: () => controller?.cancel(),
        quit: onQuit,
        now: now ?? Date.now,
        setNotice: (text) => store.setSession({ notice: text }),
        later: (fn, ms) => {
          setTimeout(fn, ms);
        },
      }),
    [controller, store, onQuit, now],
  );

  useKeyboard((key) => {
    const l = layoutRef.current;
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      return controller ? ctrlC.press() : onQuit();
    }
    const ui = store.getSnapshot().ui;
    if (controller) {
      // A question is open: only its answers count.
      if (ui.dialog) {
        key.preventDefault();
        if (key.name === "y" || key.name === "return" || key.name === "enter") controller.answerDialog(true);
        else if (key.name === "n" || key.name === "escape") controller.answerDialog(false);
        return;
      }
      if (key.name === "escape") {
        key.preventDefault();
        return store.setFocus("input");
      }
      if (key.name === "tab") {
        key.preventDefault();
        return store.cycleFocus(l.showSide, { input: true, reverse: key.shift });
      }
      if (ui.focus === "input") {
        // Everything else is typing; only these keys are the app's.
        if (key.name === "up") {
          key.preventDefault();
          return model.up();
        }
        if (key.name === "down") {
          key.preventDefault();
          return model.down();
        }
        if (key.name === "pageup" || key.name === "pagedown") {
          key.preventDefault();
          return store.scrollFeed(key.name === "pageup" ? Math.max(1, l.feedRows - 1) : -Math.max(1, l.feedRows - 1), l.feedRows);
        }
        if (key.sequence === "?" && model.getSnapshot() === "") {
          key.preventDefault();
          return void controller.dispatch("/help");
        }
        return;
      }
      if (key.sequence === "/" && !key.ctrl && !key.meta) {
        key.preventDefault();
        model.insert("/");
        return store.setFocus("input");
      }
      if (key.name === "q" && !key.ctrl && !key.meta) return onQuit();
    } else {
      if (key.name === "q") return onQuit();
      if (key.name === "tab") return store.cycleFocus(l.showSide);
    }
    if (key.ctrl || key.meta) return;
    const rc = controller ? controller.replayControls() : replay;
    if (key.name === "space") return rc?.toggle();
    const n = Number(key.name);
    if (Number.isInteger(n) && n >= 1 && n <= SPEEDS.length) return rc?.setSpeed(SPEEDS[n - 1] as (typeof SPEEDS)[number]);
    if (ui.focus === "modules") {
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
        <text fg={palette.warn}>{"terminal too small: need " + MIN_WIDTH + "×" + (MIN_HEIGHT + (controller ? 3 : 0)) + " (80×24 recommended)"}</text>
      </box>
    );
  }
  return (
    <box style={{ flexDirection: "column", flexGrow: 1 }}>
      <Header snap={snap} width={width} palette={palette} />
      <KpiBar snap={snap} width={width} palette={palette} />
      <box style={{ flexDirection: "row", height: layout.bodyHeight, flexShrink: 0 }}>
        {snap.ui.dialog ? <ConfirmDialog dialog={snap.ui.dialog} layout={layout} palette={palette} /> : <Feed snap={snap} layout={layout} palette={palette} />}
        {layout.showSide ? <ModuleList snap={snap} layout={layout} palette={palette} /> : null}
      </box>
      {controller ? (
        <InputBar
          model={model}
          focused={snap.ui.focus === "input" && !snap.ui.dialog}
          palette={palette}
          onSubmit={(v) => {
            const line = model.submit(v);
            if (line !== "") void controller.dispatch(line);
          }}
        />
      ) : null}
      <StatusBar snap={snap} width={width} palette={palette} />
      <Footer snap={snap} width={width} palette={palette} input={controller !== undefined} />
    </box>
  );
}
