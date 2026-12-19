// Feeds a recorded run's events into the store with their original timing, scaled by the speed. Plain TS.
// Long waits (Savant calls take minutes) are capped so a replay never stalls.
import type { RunEvent } from "@submigrate/schemas";
import { SPEEDS, type ReplaySpeed, type TuiStore } from "./store";

/** The slice of timers the replayer needs, so tests can drive time by hand. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export const DEFAULT_MAX_GAP_MS = 2000;

export function parseSpeed(value: string | number | undefined): ReplaySpeed | undefined {
  if (value === undefined) return undefined;
  const s = String(value).trim().toLowerCase().replace(/x$/, "");
  if (s === "instant" || s === "max") return "instant";
  const n = Number(s);
  return SPEEDS.find((x) => x === n);
}

export function speedLabel(speed: ReplaySpeed): string {
  return speed === "instant" ? "instant" : speed + "×";
}

/** Real time to wait between two events: the recorded gap divided by the speed, never more than maxGapMs. */
export function gapDelay(prevTs: string, nextTs: string, speed: ReplaySpeed, maxGapMs: number): number {
  if (speed === "instant") return 0;
  const gap = Date.parse(nextTs) - Date.parse(prevTs);
  if (!Number.isFinite(gap) || gap <= 0) return 0;
  return Math.min(gap / speed, maxGapMs);
}

/** What the keyboard handler may do to a replay. */
export interface ReplayControls {
  toggle(): void;
  setSpeed(speed: ReplaySpeed): void;
}

export interface ReplayOptions {
  speed?: ReplaySpeed;
  maxGapMs?: number;
  clock?: Clock;
  startPaused?: boolean;
}

export class Replayer implements ReplayControls {
  private index = 0;
  private speed: ReplaySpeed;
  private paused: boolean;
  private stopped = false;
  private timer: unknown = undefined;
  private waitTotal = 0;
  private dueAt = 0;
  private pausedRemaining = 0;
  private readonly clock: Clock;
  private readonly maxGapMs: number;
  private resolveDone!: () => void;
  /** Resolves once every event has been fed (or the replay was stopped). */
  readonly done: Promise<void>;

  constructor(
    private readonly store: TuiStore,
    private readonly events: readonly RunEvent[],
    opts: ReplayOptions = {},
  ) {
    this.speed = opts.speed ?? 1;
    this.paused = opts.startPaused ?? false;
    this.maxGapMs = opts.maxGapMs ?? DEFAULT_MAX_GAP_MS;
    this.clock = opts.clock ?? realClock;
    this.done = new Promise<void>((r) => (this.resolveDone = r));
  }

  get position(): number {
    return this.index;
  }

  start(): void {
    this.publish();
    if (this.events.length === 0) return this.finish();
    if (this.speed === "instant") return this.flush();
    if (this.paused) {
      this.pausedRemaining = 0;
      return;
    }
    this.step();
  }

  toggle(): void {
    if (this.paused) this.resume();
    else this.pause();
  }

  pause(): void {
    if (this.paused || this.isDone()) return;
    this.paused = true;
    this.pausedRemaining = this.timer === undefined ? 0 : Math.max(0, this.dueAt - this.clock.now());
    this.cancelTimer();
    this.publish();
  }

  resume(): void {
    if (!this.paused || this.isDone()) return;
    this.paused = false;
    this.publish();
    if (this.index === 0) return this.step();
    this.schedule(this.pausedRemaining, this.pausedRemaining);
  }

  setSpeed(speed: ReplaySpeed): void {
    if (this.isDone() || speed === this.speed) return;
    const fractionWaited = this.timer !== undefined && this.waitTotal > 0 ? 1 - Math.max(0, this.dueAt - this.clock.now()) / this.waitTotal : 0;
    this.speed = speed;
    this.publish();
    if (speed === "instant") return this.flush();
    if (this.paused || this.timer === undefined) return;
    this.cancelTimer();
    const full = this.currentGap();
    this.schedule(full * (1 - fractionWaited), full);
  }

  /** Feeds everything that is left at once. */
  flush(): void {
    this.cancelTimer();
    if (this.index < this.events.length) {
      const rest = this.events.slice(this.index);
      this.index = this.events.length;
      this.store.feedMany(rest);
    }
    this.finish();
  }

  /** Stops without feeding anything more. */
  stop(): void {
    this.stopped = true;
    this.cancelTimer();
    this.resolveDone();
  }

  private isDone(): boolean {
    return this.stopped || this.index >= this.events.length;
  }

  private currentGap(): number {
    const prev = this.events[this.index - 1];
    const next = this.events[this.index];
    return prev && next ? gapDelay(prev.ts, next.ts, this.speed, this.maxGapMs) : 0;
  }

  private step(): void {
    this.timer = undefined;
    if (this.stopped || this.paused) return;
    const e = this.events[this.index];
    if (!e) return this.finish();
    this.index++;
    this.store.feed(e);
    this.publish();
    if (this.index >= this.events.length) return this.finish();
    const gap = this.currentGap();
    this.schedule(gap, gap);
  }

  private schedule(wait: number, total: number): void {
    this.cancelTimer();
    this.waitTotal = total;
    this.dueAt = this.clock.now() + wait;
    this.timer = this.clock.setTimeout(() => this.step(), wait);
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private finish(): void {
    this.cancelTimer();
    this.publish();
    this.resolveDone();
  }

  private publish(): void {
    this.store.setReplay({
      active: true,
      speed: this.speed,
      paused: this.paused,
      position: this.index,
      total: this.events.length,
      done: this.index >= this.events.length,
    });
  }
}
