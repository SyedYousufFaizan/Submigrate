// Cost helpers (SPEC §9.2, §8.1 prices). Prices are USD per 1M tokens.
import type { SavantUsage } from "@submigrate/schemas";

export interface SavantPrices {
  input: number;
  cachedInput: number;
  output: number;
}

export type WorkerPrices = Record<string, { input: number; output: number }>;

const M = 1_000_000;

/**
 * cost = (prompt − cached) × input + cached × cachedInput + billedOutput × output   (per 1M tokens)
 * billedOutput = completionTokens, plus reasoningTokens only when the API reports them
 * separately from completion_tokens (opts.reasoningSeparate — see docs/API_NOTES.md).
 */
export function savantCost(
  usage: SavantUsage | null,
  prices: SavantPrices,
  opts: { reasoningSeparate?: boolean } = {},
): number {
  if (!usage) return 0;
  const cached = Math.max(0, Math.min(usage.cachedTokens, usage.promptTokens));
  const uncached = Math.max(0, usage.promptTokens - cached);
  const billedOutput = usage.completionTokens + (opts.reasoningSeparate ? usage.reasoningTokens : 0);
  return (uncached * prices.input + cached * prices.cachedInput + billedOutput * prices.output) / M;
}

/** Worker cost in USD, or null when the model has no known price. */
export function workerCost(model: string, input: number, output: number, prices: WorkerPrices): number | null {
  const p = prices[model];
  if (!p) return null;
  return (input * p.input + output * p.output) / M;
}
