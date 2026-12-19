// Savant calls with the run's packed prefix (SPEC §9.4): every call is recorded in calls/NNN-<purpose>.json,
// announced as a savant_call event and added to the run totals.
import fs from "node:fs";
import {
  PackManifest,
  SavantCallRecord,
  type SavantEffort,
  type SavantPurpose,
} from "@submigrate/schemas";
import type { Run } from "../run";
import { SavantClient, type SavantCallResult, type SavantPrefix } from "../providers/savant";
import { throwIfCancelled } from "../util/cancel";

export class BudgetExceededError extends Error {
  override name = "BudgetExceededError";
}

export interface SavantSession {
  readonly prefix: SavantPrefix;
  call(purpose: SavantPurpose, taskText: string, o?: { effort?: SavantEffort; maxTokens?: number }): Promise<SavantCallResult>;
}

export interface SavantSessionOptions {
  fetch?: typeof fetch;
  /** Test hook: use this client instead of building one (its onRecord is not wired). */
  client?: SavantClient;
  /** Cancels every call of this session: no new call starts, an in-flight one is aborted (RunCancelledError). */
  signal?: AbortSignal;
}

/** Highest NNN in calls/ + 1 (a resumed run continues the numbering). */
export function nextCallNumber(callsDir: string): number {
  let max = 0;
  try {
    for (const f of fs.readdirSync(callsDir)) {
      const m = /^(\d+)-/.exec(f);
      if (m) max = Math.max(max, Number(m[1]));
    }
  } catch {
    // no calls yet
  }
  return max + 1;
}

export function callFileName(n: number, purpose: string): string {
  return String(n).padStart(3, "0") + "-" + purpose + ".json";
}

/** Loads pack/prefix.txt + pack/manifest.json; throws a readable error when the run has not been packed. */
export async function loadPrefix(run: Run): Promise<SavantPrefix> {
  let manifest: PackManifest;
  let text: string;
  try {
    manifest = PackManifest.parse(JSON.parse(await fs.promises.readFile(run.path("pack", "manifest.json"), "utf8")));
    text = await fs.promises.readFile(run.path("pack", "prefix.txt"), "utf8");
  } catch (e) {
    throw new Error("this run has no packed archive (pack/prefix.txt, pack/manifest.json): run `submigrate pack` first (" + (e instanceof Error ? e.message : String(e)) + ")");
  }
  return { text, estTokens: manifest.estTokens, cacheKey: manifest.cacheKey };
}

export async function openSavantSession(run: Run, opts: SavantSessionOptions = {}): Promise<SavantSession> {
  const prefix = await loadPrefix(run);
  const callsDir = run.path("calls");
  await fs.promises.mkdir(callsDir, { recursive: true });
  const say = (level: "info" | "warn", message: string): void => {
    void run.events.emit({ type: "log", payload: { level, message } }).catch(() => undefined);
  };
  const client =
    opts.client ??
    new SavantClient(run.cfg, {
      fetch: opts.fetch,
      startN: nextCallNumber(callsDir),
      onLog: say,
      onRecord: async (rec) => {
        const valid = SavantCallRecord.parse(rec);
        await fs.promises.writeFile(run.path("calls", callFileName(valid.n, valid.purpose)), JSON.stringify(valid, null, 2) + "\n", "utf8");
      },
    });

  return {
    prefix,
    async call(purpose, taskText, o = {}) {
      throwIfCancelled(opts.signal);
      const spent = run.state.totals.savant.costUsd;
      if (spent >= run.cfg.limits.maxRunUsd) {
        throw new BudgetExceededError("Savant spend $" + spent.toFixed(2) + " reached the limit of $" + run.cfg.limits.maxRunUsd + " (SUBMIGRATE_MAX_RUN_USD)");
      }
      const priorPrefixCalls = run.state.totals.savant.calls > 0;
      const res = await client.call({
        purpose,
        prefix,
        taskText,
        effort: o.effort ?? "high",
        maxTokens: o.maxTokens ?? 100_000,
        ...(priorPrefixCalls ? { warm: true } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      const rec = res.record;
      const u = rec.usage;
      const cacheHitPct = u && u.promptTokens > 0 ? Math.round((u.cachedTokens / u.promptTokens) * 1000) / 10 : 0;
      await run.events.emit({
        type: "savant_call",
        payload: {
          n: rec.n,
          purpose: rec.purpose,
          effort: rec.effort,
          promptTokens: u?.promptTokens ?? 0,
          cachedTokens: u?.cachedTokens ?? 0,
          completionTokens: u?.completionTokens ?? 0,
          reasoningTokens: u?.reasoningTokens ?? 0,
          costUsd: rec.costUsd,
          ttftMs: rec.ttftMs,
          durationMs: rec.durationMs,
          cacheHitPct,
        },
      });
      if (u && u.promptTokens > 0 && !run.state.calibration) {
        run.state.calibration = { estTokens: prefix.estTokens, realPromptTokens: u.promptTokens };
      }
      await run.updateTotals((t) => {
        const s = t.savant;
        s.calls += 1;
        if (u) {
          s.promptTokens += u.promptTokens;
          s.cachedTokens += u.cachedTokens;
          s.completionTokens += u.completionTokens;
          s.reasoningTokens += u.reasoningTokens;
          if (res.warm) {
            s.warmPromptTokens += u.promptTokens;
            s.warmCachedTokens += u.cachedTokens;
          }
        }
        s.costUsd += rec.costUsd;
      });
      return res;
    },
  };
}
