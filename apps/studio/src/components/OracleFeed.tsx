import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatMs, formatTokens, formatUsd, type ViewOracleEntry, type ViewState } from "@submigrate/schemas/view";
import { Rich } from "../rich";

function Card({ o }: { o: ViewOracleEntry }): ReactNode {
  const answered = o.answer !== undefined;
  const cachedPct = o.promptTokens && o.promptTokens > 0 ? ((o.cachedTokens ?? 0) / o.promptTokens) * 100 : 0;
  return (
    <article className={"oq" + (o.asker === "user" ? " oq-user" : "")}>
      <header className="oq-head">
        <span className={"oq-who" + (o.asker === "user" ? " you" : "")}>{o.asker === "user" ? "you" : o.moduleId ?? "worker"}</span>
        <span className="oq-arrow">asks Savant</span>
        <time className="oq-time">{new Date(o.askedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
      </header>
      <p className="oq-question">{o.question || "(question not shown)"}</p>
      {answered ? (
        <div className="oq-answer">
          <Rich text={o.answer ?? ""} />
        </div>
      ) : (
        <div className="oq-pending">
          Savant is reading the whole repo<span className="dots" aria-hidden="true" />
        </div>
      )}
      {answered && (
        <footer className="oq-meta">
          <span className="oq-cached">{cachedPct.toFixed(1)}% cached</span>
          <span>{formatUsd(o.costUsd ?? 0)}</span>
          <span>{formatMs(o.durationMs ?? 0)}</span>
          {o.ttftMs !== null && o.ttftMs !== undefined && <span>TTFT {formatMs(o.ttftMs)}</span>}
        </footer>
      )}
    </article>
  );
}

export interface OracleFeedProps {
  view: ViewState;
  canAsk: boolean;
  disabledReason?: string;
  onAsk: (question: string) => Promise<void>;
}

export function OracleFeed({ view, canAsk, disabledReason, onAsk }: OracleFeedProps): ReactNode {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const feedRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = feedRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [view.oracle]);

  const submit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    const q = text.trim();
    if (!q || busy || !canAsk) return;
    setBusy(true);
    setError(undefined);
    try {
      await onAsk(q);
      setText("");
      stick.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const sv = view.totals.savant;
  const ctx = view.context?.realPromptTokens ?? view.context?.estTokens;

  return (
    <aside className="panel oracle" aria-label="Savant oracle">
      <div className="panel-head">
        <h2>Savant 4M Oracle</h2>
        <span className="panel-sub">{ctx ? "whole repo in context · " + formatTokens(ctx) + " tokens" : "answers questions with the whole repo in context"}</span>
      </div>
      <div
        className="oracle-feed"
        ref={feedRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {view.oracle.length === 0 ? (
          <div className="empty">
            <div className="empty-title">No questions yet</div>
            <div className="empty-sub">When a worker is unsure how the old code behaves, it asks Savant here. You can ask too.</div>
          </div>
        ) : (
          view.oracle.map((o) => <Card key={o.qid} o={o} />)
        )}
      </div>
      <form className="oracle-input" onSubmit={(e) => void submit(e)}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) void submit(e);
          }}
          placeholder={canAsk ? "Ask Savant about the original code…" : disabledReason ?? "Select a run to ask Savant"}
          disabled={!canAsk || busy}
          rows={2}
        />
        <div className="oracle-actions">
          <span className="oracle-hint">{sv.calls > 0 ? sv.calls + " Savant calls so far" : "Enter to send · Shift+Enter for a new line"}</span>
          <button type="submit" className="btn-primary" disabled={!canAsk || busy || text.trim() === ""}>
            {busy ? "Asking…" : "Ask Savant"}
          </button>
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
      </form>
    </aside>
  );
}
