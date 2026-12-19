import { useState, type ReactNode } from "react";
import type { FeatureIR } from "@submigrate/schemas";
import type { ViewState } from "@submigrate/schemas/view";
import { api, ApiError } from "../api";
import { useAsync } from "../feed";
import { CodeBlock } from "../highlight";

/** Match an IR source path ("jmespath/lexer.py") against the files that really exist in the source folder. */
export function resolveSource(files: string[], wanted: string): string | undefined {
  if (files.includes(wanted)) return wanted;
  const base = wanted.split("/").pop() ?? wanted;
  return files.find((f) => wanted.endsWith("/" + f) || f.endsWith("/" + wanted)) ?? files.find((f) => (f.split("/").pop() ?? f) === base);
}

function Pane({ title, path, text, error, loading }: { title: string; path: string | undefined; text: string | undefined; error: Error | undefined; loading: boolean }): ReactNode {
  return (
    <div className="pane">
      <div className="pane-head">
        <span className="pane-title">{title}</span>
        <span className="mono dim">{path ?? ""}</span>
      </div>
      <div className="pane-body">
        {text !== undefined && path ? (
          <CodeBlock path={path} text={text} />
        ) : loading ? (
          <div className="empty-sub pad">Loading…</div>
        ) : error instanceof ApiError && error.status === 404 ? (
          <div className="empty-sub pad">{error.code === "file_not_found" ? "Not written yet." : error.message}</div>
        ) : error ? (
          <div className="empty-sub pad">{error.message}</div>
        ) : (
          <div className="empty-sub pad">Nothing to show.</div>
        )}
      </div>
    </div>
  );
}

export interface CodeViewProps {
  runId: string;
  view: ViewState;
  ir: FeatureIR | undefined;
  selected: string | undefined;
  onSelect: (id: string) => void;
}

export function CodeView({ runId, view, ir, selected, onSelect }: CodeViewProps): ReactNode {
  const ids = Object.keys(view.modules).sort((a, b) => (view.modules[a]!.wave - view.modules[b]!.wave) || a.localeCompare(b));
  const id = selected && view.modules[selected] ? selected : ids[0];
  const mod = id ? view.modules[id] : undefined;
  const spec = ir?.modules.find((m) => m.id === id);
  const [srcIdx, setSrcIdx] = useState(0);
  const tree = useAsync(() => api.tree(runId, "source"), [runId]);
  const srcFiles = spec?.sourceFiles ?? [];
  const treePaths = tree.data?.files.map((f) => f.path) ?? [];
  const wanted = srcFiles[Math.min(srcIdx, Math.max(0, srcFiles.length - 1))];
  const srcPath = wanted ? (resolveSource(treePaths, wanted) ?? (tree.data ? undefined : wanted)) : undefined;
  const targetPath = spec?.targetPath ?? mod?.targetPath;

  const src = useAsync(() => (srcPath ? api.file(runId, "source", srcPath) : undefined), [runId, srcPath]);
  const dst = useAsync(() => (targetPath ? api.file(runId, "target", targetPath) : undefined), [runId, targetPath, mod?.status, mod?.attempt]);

  if (ids.length === 0) {
    return (
      <div className="empty">
        <div className="empty-title">No modules yet</div>
        <div className="empty-sub">Click a module in the DAG once LIFT has planned them.</div>
      </div>
    );
  }

  return (
    <div className="codeview">
      <div className="chips">
        {ids.map((m) => (
          <button
            key={m}
            className={"chip st-" + view.modules[m]!.status + (m === id ? " on" : "")}
            onClick={() => {
              setSrcIdx(0);
              onSelect(m);
            }}
          >
            <span className="chip-dot" />
            {m}
          </button>
        ))}
      </div>
      <div className="panes">
        <div className="pane-col">
          {srcFiles.length > 1 && (
            <div className="subtabs">
              {srcFiles.map((f, i) => (
                <button key={f} className={i === srcIdx ? "on" : ""} onClick={() => setSrcIdx(i)}>
                  {f.split("/").pop()}
                </button>
              ))}
            </div>
          )}
          <Pane
            title={"Original · " + (ir?.sourceLanguage ?? "source")}
            path={srcPath ?? wanted}
            text={src.data}
            error={src.error ?? (wanted && tree.data && !srcPath ? new Error("This file is not in the source folder of this run.") : undefined)}
            loading={src.loading || tree.loading}
          />
        </div>
        <div className="pane-col">
          <Pane title={"Migrated · " + (ir?.targetLanguage ?? view.toolchain?.language ?? "target")} path={targetPath} text={dst.data} error={dst.error} loading={dst.loading} />
        </div>
      </div>
    </div>
  );
}
