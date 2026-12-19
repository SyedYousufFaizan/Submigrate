import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { WorkerSpec } from "@submigrate/schemas";
import { api, type WorkerOption } from "../api";
import { useAsync } from "../feed";

const TARGETS = [
  { id: "go", label: "Go", bin: ["go"] },
  { id: "rust", label: "Rust", bin: ["cargo"] },
  { id: "typescript", label: "TypeScript", bin: ["bun", "node"] },
  { id: "python", label: "Python", bin: ["python3"] },
  { id: "other", label: "Other…", bin: [] as string[] },
] as const;

function specFor(w: WorkerOption, fallback: WorkerSpec): WorkerSpec {
  switch (w.kind) {
    case "claude":
      return { kind: "claude", model: w.model ?? "claude-opus-5-5", effort: fallback.kind === "claude" ? fallback.effort : "high" };
    case "openai":
      return { kind: "openai", model: w.model ?? "" };
    case "gemini":
      return { kind: "gemini", model: w.model ?? "" };
    case "savant-low":
      return { kind: "savant-low" };
    case "savant":
      return { kind: "savant" };
  }
}

export function NewMigration({ onClose, onStarted }: { onClose: () => void; onStarted: (runId: string) => void }): ReactNode {
  const toolchains = useAsync(() => api.toolchains(), []);
  const workers = useAsync(() => api.workers(), []);
  const [input, setInput] = useState("");
  const [target, setTarget] = useState<(typeof TARGETS)[number]["id"]>("go");
  const [other, setOther] = useState("");
  const [workerKind, setWorkerKind] = useState<string | undefined>();
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    first.current?.focus();
    const esc = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const w = workers.data;
  const chosenKind = workerKind ?? w?.default.kind;
  const have = (bin: string): string | undefined => toolchains.data?.find((t) => t.name === bin)?.version;
  const to = target === "other" ? other.trim() : target;
  const targetInfo = TARGETS.find((t) => t.id === target)!;
  const targetOk = targetInfo.bin.length === 0 || targetInfo.bin.some((b) => have(b));

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!input.trim() || !to || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const body: Parameters<typeof api.startRun>[0] = { input: input.trim(), to, review };
      const opt = w?.workers.find((x) => x.kind === chosenKind);
      if (w && opt) body.worker = specFor(opt, w.default);
      const { runId } = await api.startRun(body);
      onStarted(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="New migration" onSubmit={(e) => void submit(e)}>
        <div className="modal-head">
          <h2>New migration</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <label className="field">
          <span>Repository</span>
          <input ref={first} value={input} onChange={(e) => setInput(e.target.value)} placeholder="/path/to/repo or https://github.com/owner/repo" spellCheck={false} />
        </label>

        <div className="field">
          <span>Target language</span>
          <div className="seg wide">
            {TARGETS.map((t) => (
              <button type="button" key={t.id} className={target === t.id ? "on" : ""} onClick={() => setTarget(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          {target === "other" && <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="e.g. zig, kotlin, elixir" spellCheck={false} />}
        </div>

        <label className="field">
          <span>Worker model</span>
          <select value={chosenKind ?? ""} onChange={(e) => setWorkerKind(e.target.value)} disabled={!w}>
            {(w?.workers ?? []).map((x) => (
              <option key={x.kind} value={x.kind} disabled={!x.available}>
                {x.label}
                {x.model ? " · " + x.model : ""}
                {x.available ? "" : " (not configured)"}
              </option>
            ))}
          </select>
        </label>

        <label className="check">
          <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /> Pause after LIFT so I can review the plan
        </label>

        <div className="field">
          <span>Toolchains on this machine</span>
          <div className="tc-list">
            {TARGETS.filter((t) => t.bin.length > 0).map((t) => {
              const found = t.bin.map(have).find(Boolean);
              return (
                <span key={t.id} className={"tc " + (found ? "ok" : "no") + (t.id === target ? " cur" : "")} title={found ?? "not found on PATH"}>
                  {found ? "✓" : "✗"} {t.label}
                </span>
              );
            })}
          </div>
          {!targetOk && toolchains.data && <div className="form-warn">No compiler for {targetInfo.label} was found — the build step will fail.</div>}
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy || !input.trim() || !to}>
            {busy ? "Starting…" : "Start migration"}
          </button>
        </div>
      </form>
    </div>
  );
}
