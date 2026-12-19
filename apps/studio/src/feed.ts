// Live / replay event feed → the one pure reducer from @submigrate/schemas/view (SPEC §17.3).
import { useEffect, useReducer, useState } from "react";
import { EVENT_TYPES, type RunEvent } from "@submigrate/schemas";
import { initialView, reduce, type ViewState } from "@submigrate/schemas/view";

export type Mode = { kind: "live" } | { kind: "replay"; speed: 1 | 5 | 20; nonce: number };
export type Conn = "idle" | "connecting" | "live" | "reconnecting" | "replaying" | "replay-done" | "error";

type Action = { type: "reset"; runId?: string } | { type: "events"; events: RunEvent[] };

function reducer(s: ViewState, a: Action): ViewState {
  if (a.type === "reset") return a.runId !== undefined ? initialView({ runId: a.runId }) : initialView();
  let next = s;
  for (const e of a.events) next = reduce(next, e);
  return next;
}

/** Subscribe to a run's SSE stream (live) or its replay and fold every event through reduce(). */
export function useRunFeed(runId: string | undefined, mode: Mode): { view: ViewState; conn: Conn } {
  const [view, dispatch] = useReducer(reducer, undefined, () => initialView());
  const [conn, setConn] = useState<Conn>("idle");
  const speed = mode.kind === "replay" ? mode.speed : 0;
  const nonce = mode.kind === "replay" ? mode.nonce : 0;

  useEffect(() => {
    dispatch(runId !== undefined ? { type: "reset", runId } : { type: "reset" });
    if (!runId) {
      setConn("idle");
      return;
    }
    const base = "/api/runs/" + encodeURIComponent(runId);
    const url = mode.kind === "live" ? base + "/events" : base + "/replay?speed=" + speed;
    let buffer: RunEvent[] = [];
    let timer: number | undefined;
    const flush = (): void => {
      timer = undefined;
      if (buffer.length === 0) return;
      const events = buffer;
      buffer = [];
      dispatch({ type: "events", events });
    };
    const es = new EventSource(url);
    setConn("connecting");
    es.onopen = () => setConn(mode.kind === "live" ? "live" : "replaying");
    es.onerror = () => setConn(es.readyState === EventSource.CLOSED ? "error" : "reconnecting");
    const onEvent = (m: MessageEvent<string>): void => {
      try {
        buffer.push(JSON.parse(m.data) as RunEvent);
      } catch {
        return;
      }
      if (timer === undefined) timer = window.setTimeout(flush, 30);
    };
    for (const t of EVENT_TYPES) es.addEventListener(t, onEvent as EventListener);
    es.addEventListener("replay_end", () => {
      flush();
      es.close();
      setConn("replay-done");
    });
    return () => {
      es.close();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [runId, mode.kind, speed, nonce]);

  return { view, conn };
}

export interface Async<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
}

/** Run an async loader when deps change; returns undefined data while loading or after an error (404 is a normal "not yet"). */
export function useAsync<T>(load: () => Promise<T> | undefined, deps: readonly unknown[]): Async<T> {
  const [state, setState] = useState<Async<T>>({ data: undefined, error: undefined, loading: false });
  useEffect(() => {
    let cancelled = false;
    const p = load();
    if (!p) {
      setState({ data: undefined, error: undefined, loading: false });
      return;
    }
    setState({ data: undefined, error: undefined, loading: true });
    p.then(
      (data) => !cancelled && setState({ data, error: undefined, loading: false }),
      (error: unknown) => !cancelled && setState({ data: undefined, error: error instanceof Error ? error : new Error(String(error)), loading: false }),
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
