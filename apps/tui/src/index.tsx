/** @jsxImportSource @opentui/react */
// Entry point of the terminal app. The CLI imports this lazily, so OpenTUI's native library loads only when the TUI opens.
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./app";

export const TUI_VERSION = "0.1.0";

export interface StartTuiOptions {
  /** Test hook: quit by itself after this many ms. */
  autoQuitMs?: number;
}

/** Takes over the terminal until the user quits, then restores it. */
export async function startTui(opts: StartTuiOptions = {}): Promise<void> {
  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  let resolveQuit!: () => void;
  const quit = new Promise<void>((r) => (resolveQuit = r));
  const root = createRoot(renderer);
  root.render(<App version={TUI_VERSION} onQuit={() => resolveQuit()} />);
  const timer = opts.autoQuitMs !== undefined ? setTimeout(() => resolveQuit(), opts.autoQuitMs) : undefined;
  try {
    await quit;
  } finally {
    if (timer) clearTimeout(timer);
    renderer.destroy();
    await renderer.closed;
  }
}
