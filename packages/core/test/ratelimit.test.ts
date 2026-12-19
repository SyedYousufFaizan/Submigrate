import { expect, test } from "bun:test";
import { RateLimiter } from "../src/providers/ratelimit";

function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
    sleeps,
  };
}

test("allows calls under the TPM budget without waiting", async () => {
  const c = fakeClock();
  const rl = new RateLimiter({ tpm: 1000, maxConcurrent: 5, now: c.now, sleep: c.sleep });
  (await rl.acquire(400))();
  (await rl.acquire(500))();
  expect(c.sleeps).toEqual([]);
  expect(rl.usedTokens()).toBe(900);
});

test("waits until the rolling 60 s window has room and reports the wait", async () => {
  const c = fakeClock();
  const rl = new RateLimiter({ tpm: 1000, maxConcurrent: 5, now: c.now, sleep: c.sleep });
  (await rl.acquire(600))();
  c.advance(10_000);
  (await rl.acquire(300))();
  const waits: number[] = [];
  (await rl.acquire(500, (ms) => waits.push(ms)))();
  // first entry (t=0, 600) must leave the window: at t=60 000 → wait 50 000 ms from t=10 000
  expect(waits).toEqual([50_000]);
  expect(c.now()).toBe(60_000);
  expect(rl.usedTokens()).toBe(800);
});

test("a single request larger than the budget runs when the window is empty", async () => {
  const c = fakeClock();
  const rl = new RateLimiter({ tpm: 100, maxConcurrent: 1, now: c.now, sleep: c.sleep });
  (await rl.acquire(5_000))();
  expect(c.sleeps).toEqual([]);
  // next one must wait for the big one to expire
  (await rl.acquire(10))();
  expect(c.sleeps).toEqual([60_000]);
});

test("semaphore limits concurrency and release is idempotent", async () => {
  const c = fakeClock();
  const rl = new RateLimiter({ tpm: 1_000_000, maxConcurrent: 1, now: c.now, sleep: c.sleep });
  const r1 = await rl.acquire(1);
  let second = false;
  const p2 = rl.acquire(1).then((r) => {
    second = true;
    return r;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(second).toBe(false);
  expect(rl.inFlight()).toBe(1);
  r1();
  r1(); // idempotent
  const r2 = await p2;
  expect(second).toBe(true);
  expect(rl.inFlight()).toBe(1);
  r2();
  expect(rl.inFlight()).toBe(0);
});
