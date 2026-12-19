// Cancelling a run (TUI_PLAN.md §4.3): an AbortSignal is checked between steps; a cancelled step throws RunCancelledError.
// Steps are never cut in half: files are written whole, and a fix that has not been checked yet is put back first.

/** A run was cancelled through its AbortSignal. The stage it was in is marked failed, so `resume` runs it again. */
export class RunCancelledError extends Error {
  override name = "RunCancelledError";
  constructor(message = "run cancelled") {
    super(message);
  }
}

/** Throws RunCancelledError when the signal has been aborted. Call it between steps. */
export function throwIfCancelled(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new RunCancelledError();
}

/**
 * True when an error means "cancelled": a RunCancelledError, or any error thrown while the signal is aborted
 * (an SDK's abort error, a request cut off mid-stream, a killed child process).
 */
export function isCancellation(e: unknown, signal?: AbortSignal | null): boolean {
  return e instanceof RunCancelledError || (e instanceof Error && e.name === "RunCancelledError") || signal?.aborted === true;
}

/** The error to rethrow for a cancellation: the RunCancelledError itself, or a new one in place of an SDK abort error. */
export function asCancellation(e: unknown): RunCancelledError {
  return e instanceof RunCancelledError ? e : new RunCancelledError();
}

/** Resolves like p, or rejects with RunCancelledError as soon as the signal aborts (p keeps running). */
export function raceCancel<T>(p: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new RunCancelledError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new RunCancelledError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
