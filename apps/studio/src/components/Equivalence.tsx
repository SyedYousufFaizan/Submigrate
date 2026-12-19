import { useState, type ReactNode } from "react";
import type { EquivalenceReport, FeatureIR, Vector } from "@submigrate/schemas";
import { formatMs, type ViewState } from "@submigrate/schemas/view";

const short = (v: unknown, n: number): string => {
  const s = JSON.stringify(v) ?? "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

export interface EquivalenceProps {
  view: ViewState;
  ir: FeatureIR | undefined;
  vectors: Vector[] | undefined;
  report: EquivalenceReport | undefined;
}

export function Equivalence({ view, ir, vectors, report }: EquivalenceProps): ReactNode {
  const [sel, setSel] = useState<string | undefined>();
  const [onlyBad, setOnlyBad] = useState(false);
  const eq = view.equivalence;
  const srcLang = ir?.sourceLanguage ?? "source";
  const dstLang = ir?.targetLanguage ?? view.toolchain?.language ?? "target";
  const bad = new Map((report?.mismatches ?? []).map((m) => [m.id, m]));
  const known = eq !== undefined || report !== undefined;
  const sourceMs = eq?.sourceMs ?? report?.timing.sourceMs;
  const targetMs = eq?.targetMs ?? report?.timing.targetMs;
  const speedup = eq?.speedupX ?? report?.timing.speedupX;
  const matched = eq?.matched ?? report?.matched;
  const total = eq?.vectors ?? report?.vectors;
  const pct = eq?.parityPct ?? report?.parityPct;
  const rows = (vectors ?? []).filter((v) => !onlyBad || bad.has(v.id));
  const chosen = (vectors ?? []).find((v) => v.id === sel);
  const mismatch = chosen ? bad.get(chosen.id) : undefined;
  const maxMs = Math.max(sourceMs ?? 0, targetMs ?? 0, 1);

  if (!known && !(vectors && vectors.length > 0)) {
    return (
      <div className="empty">
        <div className="empty-title">Parity is measured in the VERIFY stage</div>
        <div className="empty-sub">Both programs get the same test vectors; the outputs must match exactly.</div>
      </div>
    );
  }

  return (
    <div className="eq">
      <div className="eq-summary">
        <div className="eq-parity">
          <span className={"eq-big" + (matched !== undefined && matched === total ? " good" : "")} key={String(matched)}>
            {matched !== undefined && total !== undefined ? matched + "/" + total : "—"}
          </span>
          <span className="eq-caption">{pct !== undefined ? pct.toFixed(1) + "% parity" : "waiting for VERIFY"}</span>
        </div>
        {sourceMs !== undefined && targetMs !== undefined && (
          <div className="eq-timing">
            <div className="eq-time-row">
              <span>{srcLang}</span>
              <div className="eq-track">
                <i className="src" style={{ width: (sourceMs / maxMs) * 100 + "%" }} />
              </div>
              <b>{formatMs(sourceMs)}</b>
            </div>
            <div className="eq-time-row">
              <span>{dstLang}</span>
              <div className="eq-track">
                <i className="dst" style={{ width: Math.max(2, (targetMs / maxMs) * 100) + "%" }} />
              </div>
              <b>{formatMs(targetMs)}</b>
            </div>
            <div className="eq-note">
              {speedup !== undefined ? (speedup >= 1 ? speedup.toFixed(1) + "× faster" : speedup > 0 ? (1 / speedup).toFixed(1) + "× slower" : "") : ""} · in-process timing{report ? " · " + report.timing.iterations + " iterations" : ""}
            </div>
          </div>
        )}
        {report && <div className="eq-note">fix rounds: {report.fixRounds}</div>}
      </div>

      <div className="eq-table">
        <div className="eq-toolbar">
          <span>{vectors ? vectors.length + " vectors" : "vectors load after LIFT"}</span>
          <label className="check">
            <input type="checkbox" checked={onlyBad} onChange={(e) => setOnlyBad(e.target.checked)} /> mismatches only
          </label>
        </div>
        <div className="eq-scroll">
          <table>
            <thead>
              <tr>
                <th>id</th>
                <th>op</th>
                <th>args</th>
                <th>why</th>
                <th className="c">match</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => {
                const isBad = bad.has(v.id);
                return (
                  <tr key={v.id} className={(sel === v.id ? "sel " : "") + (isBad ? "bad" : "")} onClick={() => setSel(v.id)}>
                    <td className="mono">{v.id}</td>
                    <td className="mono">{v.op}</td>
                    <td className="mono args">{short(v.args, 64)}</td>
                    <td className="why">{v.why}</td>
                    <td className="c">{!report ? <span className="dim">–</span> : isBad ? <span className="x">✗</span> : <span className="ok">✓</span>}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="dim pad">
                    {onlyBad ? "No mismatches." : "No vectors yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="eq-detail">
        {chosen ? (
          <>
            <div className="eq-detail-head">
              <b className="mono">{chosen.id}</b> <span className="dim">{chosen.op}</span>
              {chosen.ref && <span className="dim"> · {chosen.ref}</span>}
            </div>
            <div className="label">input</div>
            <pre className="json">{JSON.stringify(chosen.args, null, 2)}</pre>
            {mismatch ? (
              <>
                <div className="grid2">
                  <div>
                    <div className="label">{srcLang} output</div>
                    <pre className="json">{JSON.stringify(mismatch.source.ok ? mismatch.source.value : { error: mismatch.source.errorCategory, message: mismatch.source.errorMessage }, null, 2)}</pre>
                  </div>
                  <div>
                    <div className="label">{dstLang} output</div>
                    <pre className="json">{JSON.stringify(mismatch.target.ok ? mismatch.target.value : { error: mismatch.target.errorCategory, message: mismatch.target.errorMessage }, null, 2)}</pre>
                  </div>
                </div>
                <div className="label">diff</div>
                <pre className="json diff">{mismatch.diff.join("\n") || "(no diff lines)"}</pre>
              </>
            ) : (
              <div className="eq-same">{report ? "Both programs returned identical output." : "Waiting for the equivalence report."}</div>
            )}
          </>
        ) : (
          <div className="empty">
            <div className="empty-title">Pick a vector</div>
            <div className="empty-sub">Click a row to see its input and, if the programs disagree, both outputs and the diff.</div>
          </div>
        )}
      </div>
    </div>
  );
}
