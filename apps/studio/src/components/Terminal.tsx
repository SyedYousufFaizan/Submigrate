import { useEffect, useRef, useState, type ReactNode } from "react";
import type { TerminalEntry, ViewState } from "@submigrate/schemas/view";

function offset(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

function glyphClass(text: string): string {
  const c = text.trimStart()[0];
  if (c === "✓") return " g-ok";
  if (c === "✗") return " g-bad";
  if (c === "⚑" || c === "⚠") return " g-warn";
  if (c === "⇢" || c === "⇠") return " g-oracle";
  if (c === "↻") return " g-heal";
  return "";
}

function Line({ e, t0 }: { e: TerminalEntry; t0: number }): ReactNode {
  const m = /^(▸ (?:WAVE \d+|[A-Z]+))(\s*)(.*)$/.exec(e.text);
  const ts = Date.parse(e.ts);
  return (
    <div className={"tl tl-" + e.level + glyphClass(e.text)}>
      <span className="tl-time">{Number.isFinite(ts) ? offset(ts - t0) : ""}</span>
      {m ? (
        <span className="tl-text">
          <span className="tl-label">{m[1]}</span>
          {m[2]}
          {m[3]}
        </span>
      ) : (
        <span className="tl-text">{e.text}</span>
      )}
    </div>
  );
}

export function Terminal({ view }: { view: ViewState }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  const [showBuild, setShowBuild] = useState(false);
  const lines = view.terminal;
  const t0 = lines.length > 0 ? Date.parse(lines[0]!.ts) : 0;

  useEffect(() => {
    const el = ref.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  const build = view.lastBuild;
  return (
    <div className="terminal-wrap">
      <div
        className="terminal"
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          followRef.current = atEnd;
          setFollow(atEnd);
        }}
      >
        {lines.length === 0 ? (
          <div className="tl tl-info">
            <span className="tl-time">--:--</span>
            <span className="tl-text dim">Waiting for the first event…</span>
          </div>
        ) : (
          lines.map((e) => <Line key={e.seq} e={e} t0={t0} />)
        )}
        {showBuild && build && <pre className="build-tail">{build.outputTail || "(no output)"}</pre>}
      </div>
      <div className="terminal-tools">
        {build && (
          <button className="link" onClick={() => setShowBuild((v) => !v)}>
            {showBuild ? "hide" : "show"} last build output ({build.phase}
            {build.wave !== undefined ? " wave " + build.wave : ""} · {build.ok ? "ok" : "failed"})
          </button>
        )}
        {!follow && (
          <button
            className="link"
            onClick={() => {
              followRef.current = true;
              setFollow(true);
              if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
            }}
          >
            ↓ follow
          </button>
        )}
      </div>
    </div>
  );
}
