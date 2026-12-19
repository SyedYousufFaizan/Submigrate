import type { ReactNode } from "react";
import type { RunSummary, StageName } from "@submigrate/schemas";
import { STAGES } from "@submigrate/schemas";
import type { ViewState } from "@submigrate/schemas/view";
import type { Conn, Mode } from "../feed";

const STAGE_LABEL: Record<StageName, string> = { pack: "Pack", lift: "Lift", red: "Red", lower: "Lower", verify: "Verify" };

function Logo(): ReactNode {
  return (
    <svg className="logo" viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#0b0d12" stroke="#2a3040" />
      <path d="M8 10h9a4 4 0 0 1 0 8H12m0 0 3-3m-3 3 3 3M24 22h-9" fill="none" stroke="#22d3ee" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StageStrip({ view }: { view: ViewState }): ReactNode {
  return (
    <ol className="stages" aria-label="pipeline stages">
      {STAGES.map((st) => {
        const s = view.stages[st];
        return (
          <li key={st} className={"stage stage-" + s.status} title={s.error ?? s.status}>
            <span className="stage-dot" key={s.status}>
              {s.status === "done" ? "✓" : s.status === "failed" ? "✕" : ""}
            </span>
            <span className="stage-name">{STAGE_LABEL[st]}</span>
          </li>
        );
      })}
    </ol>
  );
}

const CONN_LABEL: Record<Conn, string> = {
  idle: "no run",
  connecting: "connecting…",
  live: "live",
  reconnecting: "reconnecting…",
  replaying: "replaying",
  "replay-done": "replay finished",
  error: "disconnected",
};

export interface HeaderProps {
  runs: RunSummary[];
  runId: string | undefined;
  onPick: (id: string) => void;
  fixture: boolean;
  view: ViewState;
  conn: Conn;
  mode: Mode;
  onMode: (m: Mode) => void;
  onNew: () => void;
}

function runStatus(r: RunSummary): string {
  const sts = Object.values(r.stages).map((s) => s.status);
  if (sts.includes("failed")) return "failed";
  if (sts.includes("running")) return "running";
  if (sts.every((s) => s === "done")) return "done";
  return "in progress";
}

export function Header(p: HeaderProps): ReactNode {
  const speeds = [1, 5, 20] as const;
  return (
    <header className="header">
      <div className="brand">
        <Logo />
        <span className="brand-name">SubMigrate</span>
        <span className="brand-sub">Studio</span>
      </div>

      <label className="picker">
        <span className="picker-label">Run</span>
        <select value={p.runId ?? ""} onChange={(e) => p.onPick(e.target.value)} aria-label="Choose a run" disabled={p.runs.length === 0}>
          {p.runs.length === 0 && <option value="">No runs yet</option>}
          {p.runs.map((r) => (
            <option key={r.runId} value={r.runId}>
              {(r.fixture ? "[FIXTURE] " : "") + r.runId + " · " + r.input.value.replace(/^.*[\\/]/, "") + " → " + r.target.language + " · " + runStatus(r)}
            </option>
          ))}
        </select>
      </label>

      {p.fixture && (
        <span className="badge-fixture" title="Hand-written sample data — not a real migration">
          FIXTURE
          <small>sample data</small>
        </span>
      )}

      <StageStrip view={p.view} />

      <div className="header-right">
        <div className="seg" role="group" aria-label="Live or replay">
          <button className={p.mode.kind === "live" ? "on" : ""} onClick={() => p.onMode({ kind: "live" })} disabled={!p.runId}>
            <span className={"dot dot-" + (p.mode.kind === "live" ? p.conn : "off")} />
            Live
          </button>
          {speeds.map((s) => (
            <button
              key={s}
              className={p.mode.kind === "replay" && p.mode.speed === s ? "on" : ""}
              onClick={() => p.onMode({ kind: "replay", speed: s, nonce: Date.now() })}
              disabled={!p.runId}
              title={"Replay this run's events at " + s + "× speed"}
            >
              {s}×
            </button>
          ))}
        </div>
        <span className={"conn conn-" + p.conn}>{CONN_LABEL[p.conn]}</span>
        <button className="btn-primary" onClick={p.onNew}>
          New migration
        </button>
      </div>
    </header>
  );
}
