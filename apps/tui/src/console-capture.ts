// While the terminal app runs, anything that calls console.log/info/warn/error/debug must not draw over the screen.
// The lines go to a sink instead (the controller puts them in the feed). Plain TS.
import { format } from "node:util";

export type ConsoleLevel = "info" | "warn" | "error";
const METHODS = ["log", "info", "debug", "warn", "error"] as const;

/** Redirects the global console's output methods to the sink; returns a function that puts the originals back. */
export function captureConsole(sink: (level: ConsoleLevel, text: string) => void): () => void {
  const target = globalThis.console as unknown as Record<string, (...args: unknown[]) => void>;
  const originals = new Map<string, (...args: unknown[]) => void>();
  for (const m of METHODS) {
    originals.set(m, target[m]!);
    const level: ConsoleLevel = m === "warn" ? "warn" : m === "error" ? "error" : "info";
    target[m] = (...args: unknown[]): void => {
      try {
        for (const line of format(...args).split("\n")) if (line.trim() !== "") sink(level, line);
      } catch {
        // a broken sink must never break the code that logged
      }
    };
  }
  return () => {
    for (const [m, fn] of originals) target[m] = fn;
  };
}
