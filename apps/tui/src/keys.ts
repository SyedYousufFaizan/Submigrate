// Key handling that needs no terminal: the Ctrl-C rules. Plain TS, so the rules are tested with a fake clock.

/** A second Ctrl-C within this long after the first one quits (TUI_PLAN §5.3). */
export const CTRL_C_WINDOW_MS = 2000;

export interface CtrlCEnv {
  /** A stage is running (or a question is waiting for an answer): Ctrl-C stops that before it quits. */
  isBusy(): boolean;
  /** Stop the running stage, or close the question. */
  cancel(): void;
  quit(): void;
  now(): number;
  /** Text for the status bar ("press Ctrl-C again to quit"), or null to clear it. */
  setNotice(text: string | null): void;
  /** Run fn after ms (used to take the notice away again). */
  later(fn: () => void, ms: number): void;
}

/**
 * Ctrl-C: if a stage is running, the first press cancels it and a second press within 2 s quits; if nothing runs, it quits.
 */
export function createCtrlC(env: CtrlCEnv): { press(): void } {
  let lastCancelAt: number | undefined;
  return {
    press(): void {
      const now = env.now();
      if (!env.isBusy()) {
        env.setNotice(null);
        env.quit();
        return;
      }
      if (lastCancelAt !== undefined && now - lastCancelAt <= CTRL_C_WINDOW_MS) {
        env.quit();
        return;
      }
      lastCancelAt = now;
      env.cancel();
      env.setNotice("Ctrl-C again within 2 s quits");
      env.later(() => {
        if (lastCancelAt === now) env.setNotice(null);
      }, CTRL_C_WINDOW_MS);
    },
  };
}
