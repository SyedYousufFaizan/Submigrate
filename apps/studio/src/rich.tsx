// Safe text rendering for model answers: ```code blocks```, `inline code` and line breaks. No HTML is ever injected.
import type { ReactNode } from "react";

function Inline({ text }: { text: string }): ReactNode {
  const bits = text.split(/(`[^`\n]+`)/g);
  return (
    <span className="rich-text">
      {bits.map((b, i) => (b.length > 2 && b.startsWith("`") && b.endsWith("`") ? <code key={i}>{b.slice(1, -1)}</code> : b))}
    </span>
  );
}

export function Rich({ text }: { text: string }): ReactNode {
  const parts = text.split(/```[A-Za-z0-9_+-]*\n?([\s\S]*?)```/g);
  return (
    <div className="rich">
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="rich-pre">
            <code>{p.replace(/\n$/, "")}</code>
          </pre>
        ) : p.trim() === "" ? null : (
          <Inline key={i} text={p.replace(/^\n+|\n+$/g, "")} />
        ),
      )}
    </div>
  );
}
