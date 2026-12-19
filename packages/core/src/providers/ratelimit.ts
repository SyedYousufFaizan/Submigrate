// Rate limiter for SubQ (SPEC §9.3): token bucket over a rolling 60 s window + a semaphore.
// Clock and sleep are injectable so tests run instantly.

export interface RateLimiterOptions {
  /** Input tokens allowed per rolling 60 s window. */
  tpm: number;
  /** Max calls in flight at once. */
  maxConcurrent: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const WINDOW_MS = 60_000;

export class RateLimiter {
  private readonly tpm: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private entries: { t: number; tokens: number }[] = [];
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(opts: RateLimiterOptions) {
    this.tpm = Math.max(1, opts.tpm);
    this.maxConcurrent = Math.max(1, Math.floor(opts.maxConcurrent));
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Tokens counted in the current window (after pruning). */
  usedTokens(): number {
    this.prune(this.now());
    return this.entries.reduce((s, e) => s + e.tokens, 0);
  }

  inFlight(): number {
    return this.active;
  }

  /**
   * Waits until a concurrency slot is free AND the window has room for estTokens.
   * A request larger than the whole budget is allowed once the window is empty.
   * Returns a release function (idempotent) that frees the concurrency slot.
   */
  async acquire(estTokens: number, onWait?: (ms: number) => void): Promise<() => void> {
    await this.takeSlot();
    try {
      const est = Math.max(0, Math.ceil(estTokens));
      for (;;) {
        const now = this.now();
        this.prune(now);
        const used = this.entries.reduce((s, e) => s + e.tokens, 0);
        if (this.entries.length === 0 || used + est <= this.tpm) {
          this.entries.push({ t: now, tokens: est });
          break;
        }
        // Earliest moment enough old entries have left the window.
        let remaining = used;
        let until = now;
        for (const e of this.entries) {
          remaining -= e.tokens;
          until = e.t + WINDOW_MS;
          if (remaining + est <= this.tpm || remaining <= 0) break;
        }
        const ms = Math.max(1, until - now);
        onWait?.(ms);
        await this.sleep(ms);
      }
    } catch (err) {
      this.releaseSlot();
      throw err;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseSlot();
    };
  }

  private prune(now: number): void {
    while (this.entries.length > 0 && now - this.entries[0]!.t >= WINDOW_MS) this.entries.shift();
  }

  private takeSlot(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}
