/** @jsxImportSource @opentui/react */
// Entry point of the terminal app. The CLI imports this lazily, so OpenTUI's native library loads only when the TUI opens.
import path from "node:path";
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { loadConfig, type Config } from "@submigrate/core/config";
import { App } from "./app";
import { captureConsole } from "./console-capture";
import { Controller, envEditor, type Editor } from "./controller";
import { latestRunId, runExists } from "./runs";
import type { ReplaySpeed } from "./store";

export const TUI_VERSION = "0.1.0";
export { parseSpeed, speedLabel } from "./replay";
export type { ReplaySpeed } from "./store";

export interface StartTuiOptions {
  /** Test hook: quit by itself after this many ms. */
  autoQuitMs?: number;
  /** Where runs live. Default: the config's runsDir ("./runs"). */
  runsDir?: string;
  /** Which run to open. Without it, `pick` decides. */
  runId?: string;
  /** With no runId: "latest" opens the newest run folder (default); "unfinished" the newest run that has not finished, else the start screen. */
  pick?: "latest" | "unfinished";
  /** Play the run back with its original timing instead of showing it all at once. */
  replay?: boolean;
  /** Replay speed: 1, 5, 20 or "instant" (default 5). */
  speed?: ReplaySpeed;
  /** The CLI's config (getConfig). Without it the app loads one from the environment. */
  config?: Config;
  /** Stages call this instead of the network (tests). */
  fetch?: typeof fetch;
  /** The review pause's editor (default: $EDITOR / $VISUAL). */
  editor?: Editor;
}

/** Takes over the terminal until the user quits, then restores it. */
export async function startTui(opts: StartTuiOptions = {}): Promise<void> {
  const config = opts.config ?? loadConfig(process.env);
  if (opts.runsDir !== undefined) config.runsDir = opts.runsDir;
  const runsDir = path.resolve(config.runsDir);

  // Everything that can fail is read before the terminal is taken over, so errors print normally.
  if (opts.runId !== undefined && !runExists(runsDir, opts.runId)) throw new Error('no run "' + opts.runId + '" in ' + config.runsDir);
  let quitApp: () => void = () => undefined;
  const controller = new Controller({
    config,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    editor: opts.editor ?? envEditor(),
    // With --replay the keys that control the replay (space, 1-4) work at once, so the feed has the focus.
    focus: opts.replay ? "feed" : "input",
    quit: () => quitApp(),
  });
  const runId = opts.runId ?? (opts.pick === "unfinished" ? await controller.latestUnfinishedRunId() : latestRunId(runsDir));
  if (runId !== undefined) await controller.openRun(runId, { quiet: true });
  else controller.welcome(opts.pick === "unfinished" ? latestRunId(runsDir) : undefined);

  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  controller.setTerminal({ suspend: () => renderer.suspend(), resume: () => renderer.resume() });
  // Nothing may write to the screen behind OpenTUI's back: console output becomes feed lines.
  const restoreConsole = captureConsole((level, text) => controller.log(level, text));

  let resolveQuit!: () => void;
  const quit = new Promise<void>((r) => (resolveQuit = r));
  let leaving: Promise<void> | undefined;
  quitApp = (): void => {
    // The first request stops the running stage (up to 10 s) and then leaves; a second one leaves at once.
    if (leaving) return resolveQuit();
    leaving = controller.shutdown().then(() => resolveQuit());
  };

  const root = createRoot(renderer);
  root.render(<App version={TUI_VERSION} controller={controller} onQuit={quitApp} />);
  if (opts.replay && runId !== undefined) await controller.replay(opts.speed ?? 5);
  const timer = opts.autoQuitMs !== undefined ? setTimeout(quitApp, opts.autoQuitMs) : undefined;
  try {
    await quit;
  } finally {
    if (timer) clearTimeout(timer);
    restoreConsole();
    await controller.shutdown(0);
    renderer.destroy();
    await renderer.closed;
  }
}
