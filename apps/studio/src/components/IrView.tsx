import type { ReactNode } from "react";
import type { FeatureIR, Vector } from "@submigrate/schemas";
import type { ViewState } from "@submigrate/schemas/view";

function List({ title, items }: { title: string; items: string[] }): ReactNode {
  if (items.length === 0) return null;
  return (
    <div className="ir-block">
      <div className="label">{title}</div>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

export interface IrViewProps {
  ir: FeatureIR | undefined;
  vectors: Vector[] | undefined;
  view: ViewState;
  selected: string | undefined;
  onSelect: (id: string) => void;
  loading: boolean;
}

export function IrView({ ir, vectors, view, selected, onSelect, loading }: IrViewProps): ReactNode {
  if (!ir) {
    return (
      <div className="empty">
        <div className="empty-title">{loading ? "Loading the plan…" : "The IR appears after LIFT"}</div>
        <div className="empty-sub">Savant writes a language-neutral plan of the whole repo: modules, locked API, dark behaviours and test vectors.</div>
      </div>
    );
  }
  const spec = ir.modules.find((m) => m.id === selected) ?? ir.modules[0]!;
  const tc = ir.targetToolchain;
  return (
    <div className="ir">
      <div className="ir-side">
        <div className="ir-title">{ir.projectName}</div>
        <p className="ir-summary">{ir.summary}</p>
        <dl className="kv">
          <dt>route</dt>
          <dd>
            {ir.sourceLanguage} → {ir.targetLanguage}
            {ir.targetFramework ? " (" + ir.targetFramework + ")" : ""}
          </dd>
          <dt>package</dt>
          <dd className="mono">{ir.packageName}</dd>
          <dt>build</dt>
          <dd className="mono">{tc.buildCmd}</dd>
          <dt>test</dt>
          <dd className="mono">{tc.testCmd}</dd>
          <dt>features</dt>
          <dd>{ir.features.length}</dd>
          <dt>dark code</dt>
          <dd>{ir.darkCode.length}</dd>
          <dt>vectors</dt>
          <dd>{vectors?.length ?? view.vectors ?? "—"}</dd>
        </dl>
        <List title="Cross-language notes" items={ir.crossLanguageShiftNotes} />
      </div>
      <div className="ir-main">
        <div className="chips">
          {ir.modules.map((m) => (
            <button key={m.id} className={"chip st-" + (view.modules[m.id]?.status ?? "pending") + (m.id === spec.id ? " on" : "")} onClick={() => onSelect(m.id)}>
              <span className="chip-dot" />
              {m.id}
            </button>
          ))}
        </div>
        <div className="ir-spec">
          <div className="ir-spec-head">
            <b>{spec.title}</b>
            <span className="mono dim">
              {spec.sourceFiles.join(", ") || "—"} → {spec.targetPath} (tests: {spec.testPath})
            </span>
          </div>
          <div className="ir-cols">
            <div>
              {spec.dependsOn.length > 0 && <List title="Depends on" items={spec.dependsOn} />}
              <List title="Public signatures (locked)" items={spec.publicSignatures} />
              <List title="Behaviour rules" items={spec.behavioralRules} />
            </div>
            <div>
              <List title="Edge cases from the human tests" items={spec.edgeCasesFromHumanTests} />
              <List title="Git history hazards" items={spec.gitHistoryHazards} />
              <List title="Untested behaviours to preserve" items={spec.untestedDarkBehaviors} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
