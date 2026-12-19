import type { ReactNode } from "react";
import { formatInt, formatMs, formatTokens, formatUsd, kpis, type ViewState } from "@submigrate/schemas/view";

/** Savant 1.4 context window: input + output (SPEC §2). */
const WINDOW_TOKENS = 4_194_304;
const NBSP = "\xa0";

interface Tile {
  id: string;
  label: string;
  value: string;
  unit?: string;
  sub?: string;
  tip?: string;
  bar?: number; // 0..1
  tone?: "good" | "warn" | "muted";
}

function Kpi({ t }: { t: Tile }): ReactNode {
  return (
    <div className={"kpi" + (t.tone ? " kpi-" + t.tone : "")} data-tip={t.tip} tabIndex={t.tip ? 0 : undefined}>
      <div className="kpi-label">{t.label}</div>
      <div className="kpi-value">
        <span key={t.value} className="flash">
          {t.value}
        </span>
        {t.unit && <span className="kpi-unit">{t.unit}</span>}
      </div>
      <div className="kpi-sub">{t.sub ?? NBSP}</div>
      {t.bar !== undefined && (
        <div className="kpi-bar">
          <i style={{ width: Math.max(0, Math.min(1, t.bar)) * 100 + "%" }} />
        </div>
      )}
    </div>
  );
}

export function KpiBar({ view }: { view: ViewState }): ReactNode {
  const k = kpis(view);
  const sv = view.totals.savant;
  const eq = view.equivalence;
  const none = "—";

  const tiles: Tile[] = [
    k.contextTokens
      ? {
          id: "ctx",
          label: "Context packed",
          value: formatTokens(k.contextTokens.value),
          unit: k.contextTokens.estimated ? "tok est." : "tokens",
          sub: ((k.contextTokens.value / WINDOW_TOKENS) * 100).toFixed(0) + "% of the 4.19M window",
          bar: k.contextTokens.value / WINDOW_TOKENS,
          tip: k.contextTokens.estimated
            ? "Local estimate (~4 chars per token) until Savant reports real usage"
            : "Prompt tokens Savant counted on the first call",
        }
      : { id: "ctx", label: "Context packed", value: none, sub: "waiting for PACK", tone: "muted" },
    k.cacheHitWarmPct !== null
      ? {
          id: "cache",
          label: "Cache hit (warm)",
          value: k.cacheHitWarmPct.toFixed(1),
          unit: "%",
          sub: formatInt(sv.warmCachedTokens) + " of " + formatInt(sv.warmPromptTokens) + " tok",
          bar: k.cacheHitWarmPct / 100,
          tone: "good",
          tip: "Cached prompt tokens ÷ prompt tokens, warm calls only (the first call is always cold)",
        }
      : { id: "cache", label: "Cache hit (warm)", value: none, sub: "needs a second Savant call", tone: "muted" },
    k.tests
      ? {
          id: "tests",
          label: "Native tests",
          value: k.tests.passed + "/" + k.tests.total,
          sub: view.redBaseline
            ? "RED " + view.redBaseline.passed + "/" + view.redBaseline.total + " → " + (k.tests.passed === k.tests.total ? "GREEN" : "in progress")
            : view.tests?.phase,
          bar: k.tests.total > 0 ? k.tests.passed / k.tests.total : 0,
          tone: k.tests.total > 0 && k.tests.passed === k.tests.total ? "good" : undefined,
          tip: "Tests of the target language that pass right now",
        }
      : view.redBaseline
        ? { id: "tests", label: "Native tests", value: view.redBaseline.passed + "/" + view.redBaseline.total, sub: "RED baseline", bar: 0 }
        : { id: "tests", label: "Native tests", value: none, sub: "waiting for RED", tone: "muted" },
    k.parity
      ? {
          id: "parity",
          label: "Parity",
          value: k.parity.matched + "/" + k.parity.total,
          sub: k.parity.pct.toFixed(1) + "% same output",
          bar: k.parity.total > 0 ? k.parity.matched / k.parity.total : 0,
          tone: k.parity.matched === k.parity.total ? "good" : "warn",
          tip: "Vectors where the old and the new program print the same JSON",
        }
      : { id: "parity", label: "Parity", value: none, sub: "waiting for VERIFY", tone: "muted" },
    k.speedupX !== null
      ? {
          id: "speed",
          label: "Speedup",
          value: k.speedupX.toFixed(1),
          unit: "×",
          sub: eq ? "source " + formatMs(eq.sourceMs) + " → target " + formatMs(eq.targetMs) : undefined,
          tip: eq ? "source " + formatMs(eq.sourceMs) + " vs target " + formatMs(eq.targetMs) + " · in-process timing" : "in-process timing",
        }
      : { id: "speed", label: "Speedup", value: none, sub: "waiting for VERIFY", tone: "muted" },
    {
      id: "cost",
      label: "Savant spend",
      value: formatUsd(k.savantCostUsd),
      sub: sv.calls + (sv.calls === 1 ? " call" : " calls") + (k.workerCostUsd !== null ? " · workers " + formatUsd(k.workerCostUsd) : " · workers not priced"),
      tip: k.workerCostUsd !== null ? "Worker models cost " + formatUsd(k.workerCostUsd) + " on top" : "Worker cost is not known for this worker",
    },
  ];

  return (
    <section className="kpis" aria-label="Key numbers">
      {tiles.map((t) => (
        <Kpi key={t.id} t={t} />
      ))}
    </section>
  );
}
