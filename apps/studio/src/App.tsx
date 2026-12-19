import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { RunSummary } from "@submigrate/schemas";
import { api } from "./api";
import { CodeView } from "./components/CodeView";
import { Dag } from "./components/Dag";
import { Equivalence } from "./components/Equivalence";
import { Header } from "./components/Header";
import { IrView } from "./components/IrView";
import { KpiBar } from "./components/KpiBar";
import { NewMigration } from "./components/NewMigration";
import { OracleFeed } from "./components/OracleFeed";
import { Terminal } from "./components/Terminal";
import { useAsync, useRunFeed, type Mode } from "./feed";

type TabId = "terminal" | "equivalence" | "code" | "ir";
const TABS: { id: TabId; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "equivalence", label: "Equivalence" },
  { id: "code", label: "Code" },
  { id: "ir", label: "IR" },
];

function initialRunId(): string | undefined {
  return new URLSearchParams(window.location.search).get("run") ?? undefined;
}

export function App(): ReactNode {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState<string | undefined>(initialRunId);
  const [mode, setMode] = useState<Mode>({ kind: "live" });
  const [tab, setTab] = useState<TabId>("terminal");
  const [selected, setSelected] = useState<string | undefined>();
  const [dialog, setDialog] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>();

  const refreshRuns = useCallback(async (): Promise<RunSummary[]> => {
    try {
      const list = await api.runs();
      setRuns(list);
      setLoadError(undefined);
      return list;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      return [];
    }
  }, []);

  useEffect(() => {
    void refreshRuns();
    const t = window.setInterval(() => void refreshRuns(), 4000);
    return () => window.clearInterval(t);
  }, [refreshRuns]);

  // No ?run=…: open the newest run.
  useEffect(() => {
    if (runId === undefined && runs[0]) setRunId(runs[0].runId);
  }, [runId, runs]);

  const pick = useCallback((id: string) => {
    setRunId(id || undefined);
    setMode({ kind: "live" });
    setSelected(undefined);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("run", id);
    else url.searchParams.delete("run");
    window.history.replaceState(null, "", url);
  }, []);

  const { view, conn } = useRunFeed(runId, mode);
  const summary = runs.find((r) => r.runId === runId);
  const hasIr = view.toolchain !== undefined;
  const irData = useAsync(() => (runId && hasIr ? api.ir(runId) : undefined), [runId, hasIr]);
  const eqKey = view.equivalence ? view.equivalence.round + ":" + view.equivalence.matched : "";
  const report = useAsync(() => (runId && eqKey ? api.report(runId) : undefined), [runId, eqKey]);

  const ir = irData.data?.ir;
  const vectors = irData.data?.vectors;
  const fixture = view.fixture || summary?.fixture === true;
  const ask = useCallback(async (q: string) => void (runId && (await api.ask(runId, q))), [runId]);

  const onSelectModule = useCallback((id: string) => {
    setSelected(id);
    setTab("code");
  }, []);

  const body = useMemo((): ReactNode => {
    switch (tab) {
      case "terminal":
        return <Terminal view={view} />;
      case "equivalence":
        return <Equivalence view={view} ir={ir} vectors={vectors} report={report.data} />;
      case "code":
        return runId ? <CodeView runId={runId} view={view} ir={ir} selected={selected} onSelect={setSelected} /> : null;
      case "ir":
        return <IrView ir={ir} vectors={vectors} view={view} selected={selected} onSelect={setSelected} loading={irData.loading} />;
    }
  }, [tab, view, ir, vectors, report.data, runId, selected, irData.loading]);

  return (
    <div className="app">
      <Header
        runs={runs}
        runId={runId}
        onPick={pick}
        fixture={fixture}
        view={view}
        conn={conn}
        mode={mode}
        onMode={setMode}
        onNew={() => setDialog(true)}
      />
      <KpiBar view={view} />
      {loadError ? (
        <div className="banner" role="alert">
          Can't reach the SubMigrate server: {loadError}
        </div>
      ) : runs.length === 0 && runId === undefined ? (
        <div className="banner">
          No runs found in this runs folder yet. Click <b>New migration</b>, or start the Studio with <code>--runs-dir fixtures --run demo-run</code> to see the sample run.
        </div>
      ) : null}
      <main className="main">
        <Dag view={view} selected={selected} onSelect={onSelectModule} />
        <OracleFeed
          view={view}
          canAsk={runId !== undefined && mode.kind === "live"}
          disabledReason={mode.kind === "replay" ? "Switch to Live to ask a question" : undefined}
          onAsk={ask}
        />
      </main>
      <section className="bottom" aria-label="Details">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "terminal" && view.terminal.length > 0 && <span className="tab-count">{view.terminal.length}</span>}
              {t.id === "equivalence" && view.equivalence && <span className={"tab-count" + (view.equivalence.matched === view.equivalence.vectors ? " good" : " warn")}>{view.equivalence.parityPct.toFixed(0)}%</span>}
            </button>
          ))}
        </div>
        <div className="tab-body">{body}</div>
      </section>
      {dialog && (
        <NewMigration
          onClose={() => setDialog(false)}
          onStarted={(id) => {
            setDialog(false);
            void refreshRuns().then(() => pick(id));
          }}
        />
      )}
    </div>
  );
}
