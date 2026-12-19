import { expect, test } from "bun:test";
import { savantCost, workerCost } from "../src/util/cost";

const prices = { input: 0.1, cachedInput: 0.01, output: 0.5 };

test("savantCost splits cached and uncached input (SPEC §9.2)", () => {
  const usage = { promptTokens: 2_000_000, cachedTokens: 1_500_000, completionTokens: 10_000, reasoningTokens: 4_000 };
  // 500k × 0.10 + 1.5M × 0.01 + 10k × 0.50  (per 1M) = 0.05 + 0.015 + 0.005
  expect(savantCost(usage, prices)).toBeCloseTo(0.07, 10);
  // reasoning billed separately only when asked
  expect(savantCost(usage, prices, { reasoningSeparate: true })).toBeCloseTo(0.072, 10);
});

test("savantCost is 0 without usage and clamps cached to prompt", () => {
  expect(savantCost(null, prices)).toBe(0);
  const weird = { promptTokens: 100, cachedTokens: 500, completionTokens: 0, reasoningTokens: 0 };
  expect(savantCost(weird, prices)).toBeCloseTo((100 * 0.01) / 1e6, 15);
});

test("workerCost uses the price table or returns null", () => {
  const table = { "claude-opus-5-5": { input: 4, output: 20 } };
  expect(workerCost("claude-opus-5-5", 1_000_000, 100_000, table)).toBeCloseTo(6, 10);
  expect(workerCost("unknown-model", 1, 1, table)).toBeNull();
});
