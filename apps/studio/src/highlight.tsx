// A tiny, dependency-free syntax highlighter (comments, strings, numbers, keywords, calls). No CDN, works offline.
import { useMemo, type ReactNode } from "react";

const KEYWORDS = new Set(
  (
    "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var " +
    "and as assert async await class def del elif except finally from global in is lambda nonlocal not or pass raise try while with yield None True False self " +
    "as crate dyn enum extern fn impl let loop match mod move mut pub ref static trait unsafe use where " +
    "abstract declare delete export extends implements instanceof new of readonly this typeof void null undefined true false nil"
  ).split(" "),
);

const SLASH = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)|(\b\d[\d_.]*(?:[eE][+-]?\d+)?\b|\b0x[0-9a-fA-F_]+\b)|([A-Za-z_][A-Za-z0-9_]*)(\s*\()?/g;
const HASH = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d[\d_.]*(?:[eE][+-]?\d+)?\b|\b0x[0-9a-fA-F_]+\b)|([A-Za-z_][A-Za-z0-9_]*)(\s*\()?/g;

export function languageOf(path: string): "python" | "slash" | "plain" {
  if (/\.py$/.test(path)) return "python";
  if (/\.(go|rs|ts|tsx|js|jsx|java|c|h|cpp|cs|kt|swift|zig|mjs)$/.test(path)) return "slash";
  return "plain";
}

export function highlight(text: string, lang: "python" | "slash" | "plain"): ReactNode[] {
  if (lang === "plain") return [text];
  const re = new RegExp((lang === "python" ? HASH : SLASH).source, "g");
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [whole, comment, str, num, ident, call] = m;
    if (comment) out.push(<span key={key++} className="tok-c">{comment}</span>);
    else if (str) out.push(<span key={key++} className="tok-s">{str}</span>);
    else if (num) out.push(<span key={key++} className="tok-n">{num}</span>);
    else if (ident) {
      if (KEYWORDS.has(ident)) out.push(<span key={key++} className="tok-k">{ident}</span>);
      else if (call) {
        out.push(<span key={key++} className="tok-f">{ident}</span>);
        out.push(call);
      } else out.push(ident);
    } else out.push(whole);
    last = m.index + whole.length;
    if (whole.length === 0) re.lastIndex++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Monospace code view with a line-number gutter. Highlights the first 3000 lines; the rest is plain. */
export function CodeBlock({ path, text }: { path: string; text: string }): ReactNode {
  const view = useMemo(() => {
    const lines = text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const head = lines.slice(0, 3000).join("\n");
    const tail = lines.length > 3000 ? "\n" + lines.slice(3000).join("\n") : "";
    return { count: lines.length, nodes: [...highlight(head, languageOf(path)), tail] };
  }, [path, text]);
  return (
    <div className="code-scroll">
      <pre className="code-gutter" aria-hidden="true">
        {Array.from({ length: view.count }, (_, i) => i + 1).join("\n")}
      </pre>
      <pre className="code-body">
        <code>{view.nodes}</code>
      </pre>
    </div>
  );
}
