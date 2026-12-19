import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ViewModule, ViewState } from "@submigrate/schemas/view";

interface Edge {
  key: string;
  d: string;
  done: boolean;
}

export interface DagProps {
  view: ViewState;
  selected: string | undefined;
  onSelect: (id: string) => void;
}

function ModuleCard({ m, selected, escalations, onSelect, setRef }: {
  m: ViewModule;
  selected: boolean;
  escalations: number;
  onSelect: () => void;
  setRef: (el: HTMLButtonElement | null) => void;
}): ReactNode {
  const frac = m.tests && m.tests.total > 0 ? m.tests.passed / m.tests.total : 0;
  return (
    <button ref={setRef} className={"card st-" + m.status + (selected ? " selected" : "")} onClick={onSelect} title={m.note ?? m.title}>
      <div className="card-top">
        <span className="card-id">{m.id}</span>
        <span className={"pill pill-" + m.status} key={m.status}>
          {m.status}
        </span>
      </div>
      <div className="card-title">{m.title}</div>
      {m.note && <div className="card-note">{m.note}</div>}
      <div className="card-bottom">
        <span className="card-tests">{m.tests ? m.tests.passed + "/" + m.tests.total + " tests" : "no tests yet"}</span>
        <span className="card-meta">
          {m.attempt > 0 ? "attempt " + m.attempt : ""}
          {escalations > 0 ? " · ⚑ " + escalations : ""}
        </span>
      </div>
      <div className="meter">
        <i style={{ width: frac * 100 + "%" }} />
      </div>
    </button>
  );
}

export function Dag({ view, selected, onSelect }: DagProps): ReactNode {
  const mods = useMemo(() => Object.values(view.modules), [view.modules]);
  const waveCount = Math.max(view.waveCount, mods.reduce((a, m) => Math.max(a, m.wave + 1), 0));
  const columns = useMemo(() => {
    const cols: ViewModule[][] = Array.from({ length: waveCount }, () => []);
    for (const m of mods) cols[m.wave]?.push(m);
    for (const c of cols) c.sort((a, b) => a.id.localeCompare(b.id));
    return cols;
  }, [mods, waveCount]);

  const innerRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const [edges, setEdges] = useState<Edge[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  const layoutKey = mods.map((m) => m.id + ":" + m.wave + ":" + m.dependsOn.join(",") + ":" + (m.status === "green" ? "g" : "")).join("|");

  const measure = useCallback(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const box = inner.getBoundingClientRect();
    const next: Edge[] = [];
    for (const m of Object.values(view.modules)) {
      for (const dep of m.dependsOn) {
        const a = cardRefs.current.get(dep);
        const b = cardRefs.current.get(m.id);
        if (!a || !b) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const x1 = ra.right - box.left;
        const y1 = ra.top + ra.height / 2 - box.top;
        const x2 = rb.left - box.left;
        const y2 = rb.top + rb.height / 2 - box.top;
        const dx = Math.max(24, (x2 - x1) / 2);
        next.push({ key: dep + ">" + m.id, d: "M" + x1 + "," + y1 + " C" + (x1 + dx) + "," + y1 + " " + (x2 - dx) + "," + y2 + " " + x2 + "," + y2, done: view.modules[dep]?.status === "green" });
      }
    }
    setEdges(next);
    setSize({ w: inner.scrollWidth, h: inner.scrollHeight });
  }, [view.modules]);

  useLayoutEffect(() => {
    measure();
  }, [layoutKey, measure]);

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(inner);
    return () => ro.disconnect();
  }, [measure]);

  const planning = view.stages.lift.status === "running";

  return (
    <section className="panel dag-panel" aria-label="Module DAG">
      <div className="panel-head">
        <h2>Module DAG</h2>
        <span className="panel-sub">
          {mods.length > 0
            ? mods.length + " modules · " + waveCount + (waveCount === 1 ? " wave" : " waves") + " · " + mods.filter((m) => m.status === "green").length + " green"
            : "built wave by wave: a module starts when everything it depends on is green"}
        </span>
      </div>
      <div className="dag-scroll">
        {mods.length === 0 ? (
          <div className="empty">
            <div className="empty-title">{planning ? "Savant is planning the modules…" : "No modules yet"}</div>
            <div className="empty-sub">The DAG appears when the LIFT stage has split the repo into modules.</div>
          </div>
        ) : (
          <div className="dag-inner" ref={innerRef}>
            <svg className="dag-edges" width={size.w} height={size.h} aria-hidden="true">
              <defs>
                <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0 0 8 4 0 8z" fill="currentColor" />
                </marker>
              </defs>
              {edges.map((e) => (
                <path key={e.key} d={e.d} className={"edge" + (e.done ? " edge-done" : "")} markerEnd="url(#arrow)" />
              ))}
            </svg>
            {columns.map((col, w) => (
              <div className="wave" key={w}>
                <div className="wave-head">
                  <span>Wave {w}</span>
                  <span className="wave-count">
                    {col.filter((m) => m.status === "green").length}/{col.length}
                  </span>
                </div>
                {col.map((m) => (
                  <ModuleCard
                    key={m.id}
                    m={m}
                    selected={selected === m.id}
                    escalations={view.escalations.filter((e) => e.moduleId === m.id).length}
                    onSelect={() => onSelect(m.id)}
                    setRef={(el) => {
                      if (el) cardRefs.current.set(m.id, el);
                      else cardRefs.current.delete(m.id);
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
