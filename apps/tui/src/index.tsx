/** @jsxImportSource @opentui/react */
// Entry point of the terminal app. The CLI imports this lazily, so OpenTUI's native library loads only when the TUI opens.
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App, NO_RUN_MESSAGE } from "./app";
import { Replayer } from "./replay";
import { latestRunId, readEvents, readRunInfo, runExists } from "./runs";
import { TuiStore, type ReplaySpeed } from "./store";

export const TUI_VERSION = "0.1.0";
export { parseSpeed, speedLabel } from "./replay";
export type { ReplaySpeed } from "./store";

export interface StartTuiOptions {
  /** Test hook: quit by itself after this many ms. */
  autoQuitMs?: number;
  /** Where runs live (default "runs", relative to the current folder). */
  runsDir?: string;
  /** Which run to open. Default: the newest run folder, if there is one. */
  runId?: string;
  /** Play the run back with its original timing instead of showing it all at once. */
  replay?: boolean;
  /** Replay speed: 1, 5, 20 or "instant" (default 5). */
  speed?: ReplaySpeed;
}

/** Takes over the terminal until the user quits, then restores it. */
export async function startTui(opts: StartTuiOptions = {}): Promise<void> {
  const runsDir = opts.runsDir ?? "runs";
  const runId = opts.runId ?? latestRunId(runsDir);

  // Everything that can fail is read before the terminal is taken over, so errors print normally.
  let store: TuiStore | undefined;
  let events: ReturnType<typeof readEvents>["events"] = [];
  let message: string | undefined;
  if (runId !== undefined) {
    if (!runExists(runsDir, runId)) throw new Error('no run "' + runId + '" in ' + runsDir);
    const loaded = readEvents(runsDir, runId);
    events = loaded.events;
    store = new TuiStore({ run: readRunInfo(runsDir, runId) });
    store.setSkipped(loaded.badLines);
  } else {
    message = NO_RUN_MESSAGE + " (no runs found in " + runsDir + ")";
  }

  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  let resolveQuit!: () => void;
  const quit = new Promise<void>((r) => (resolveQuit = r));
  const replayer = store && opts.replay ? new Replayer(store, events, { speed: opts.speed ?? 5 }) : undefined;
  const root = createRoot(renderer);
  root.render(
    <App
      version={TUI_VERSION}
      onQuit={() => resolveQuit()}
      {...(store ? { store } : {})}
      {...(replayer ? { replay: replayer } : {})}
      {...(message ? { message } : {})}
    />,
  );
  if (store && !replayer) {
    store.feedMany(events);
    store.setReplay({ active: false, position: events.length, total: events.length, done: true });
  }
  replayer?.start();
  const timer = opts.autoQuitMs !== undefined ? setTimeout(() => resolveQuit(), opts.autoQuitMs) : undefined;
  try {
    await quit;
  } finally {
    if (timer) clearTimeout(timer);
    replayer?.stop();
    renderer.destroy();
    await renderer.closed;
  }
}
