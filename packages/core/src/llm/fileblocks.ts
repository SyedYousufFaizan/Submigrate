// FILE block parser (SPEC §14.2). Whole files only; unsafe paths are rejected, never written.
//
//   === FILE: path/relative/to/workspace.ext ===
//   <entire file content>
//   === END FILE ===

export interface FileBlock {
  path: string;
  /** Content exactly as written between the marker lines, with one trailing newline guaranteed. */
  content: string;
}

export interface RejectedBlock {
  path: string;
  reason: string;
}

export interface ParsedFileBlocks {
  files: FileBlock[];
  /** Blocks whose path failed the safety rules (relative, no "..", no leading "/", no backslashes). */
  rejected: RejectedBlock[];
  warnings: string[];
  /** Text outside the blocks (kept so the caller can log it; never written anywhere). */
  outside: string;
}

const HEADER = /^=== FILE:\s*(.+?)\s*===\s*$/;
/** Models sometimes drop the closing "===" of the footer; accept "=== END FILE" too. */
const FOOTER = /^=== END FILE(?:\s*===)?\s*$/;
const FENCE_OPEN = /^```[A-Za-z0-9_+.#-]*\s*$/;
const FENCE_CLOSE = /^```\s*$/;

/** Why a path is unsafe, or null when it is fine (SPEC §14.2, §18). */
export function unsafePathReason(p: string): string | null {
  if (p === "" || p.includes("\0")) return "empty or invalid path";
  if (p.includes("\\")) return "backslash not allowed";
  if (p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:/.test(p)) return "absolute path not allowed";
  if (p.split("/").some((part) => part === "..")) return "'..' not allowed";
  if (p.split("/").some((part) => part === "")) return "empty path segment";
  return null;
}

function cleanPath(raw: string): string {
  let p = raw.trim();
  // models sometimes wrap the path in backticks or quotes
  if (p.length >= 2 && ((p.startsWith("`") && p.endsWith("`")) || (p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'")))) {
    p = p.slice(1, -1).trim();
  }
  while (p.startsWith("./")) p = p.slice(2);
  return p;
}

/** If the whole content is wrapped in exactly one code fence, remove the fence lines. */
export function stripSingleFence(lines: string[]): string[] {
  let a = 0;
  let b = lines.length - 1;
  while (a <= b && lines[a]!.trim() === "") a++;
  while (b >= a && lines[b]!.trim() === "") b--;
  if (b - a < 1) return lines;
  if (!FENCE_OPEN.test(lines[a]!) || !FENCE_CLOSE.test(lines[b]!)) return lines;
  for (let i = a + 1; i < b; i++) {
    if (/^```/.test(lines[i]!)) return lines; // fences inside: this is real content (e.g. a markdown file)
  }
  return lines.slice(a + 1, b);
}

function finish(lines: string[]): string {
  const body = stripSingleFence(lines).join("\n");
  return body.endsWith("\n") ? body : body + "\n";
}

/** A line like "... (as above)" or "// ... rest unchanged": the model elided code instead of writing the whole file. */
const PLACEHOLDER = /^\s*(?:\/\/|#|--|\/\*|\*)?\s*(?:\.\.\.|…)\s*[([]?\s*(?:as above|rest|same as|unchanged|existing|remaining|previous|other|everything else|code as)/im;

/** True when a file body contains an elision marker instead of real code. */
export function looksLikePlaceholder(content: string): boolean {
  return PLACEHOLDER.test(content);
}

/** A line that only names a file: "FILE: a.go", "**FILE: a.go**", "### FILE: `a.go`". */
const LABEL = /^\s*[#>*\s-]*(?:===\s*)?FILE:\s*[`"']?([^\s`"'*=]+)[`"']?\s*(?:===)?[\s*]*$/;
const FENCE_ANY = /^(`{3,})[A-Za-z0-9_+.#-]*\s*$/;

/**
 * Fallback for answers that name each file on a "FILE: path" line and put its content in the next code fence
 * (Savant does this sometimes, even with the label inside a fence of its own).
 */
function parseLabeledFences(lines: string[]): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = LABEL.exec(lines[i]!);
    if (!m) continue;
    let j = i + 1;
    // a label wrapped in its own fence: skip that fence's closing line
    if (i > 0 && /^`{3,}\s*$/.test(lines[i - 1]!.trim()) && j < lines.length && /^`{3,}\s*$/.test(lines[j]!.trim())) j++;
    while (j < lines.length && lines[j]!.trim() === "") j++;
    const open = j < lines.length ? FENCE_ANY.exec(lines[j]!) : null;
    if (!open) continue;
    const close = new RegExp("^" + open[1] + "\\s*$");
    const body: string[] = [];
    let k = j + 1;
    for (; k < lines.length && !close.test(lines[k]!); k++) body.push(lines[k]!);
    if (k >= lines.length) continue; // never closed: the answer was cut off
    out.push({ path: cleanPath(m[1]!), content: body.join("\n") + "\n" });
    i = k;
  }
  return out;
}

/** Parse every FILE block in a model answer. Duplicate paths: last wins (with a warning). */
export function parseFileBlocks(text: string): ParsedFileBlocks {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const byPath = new Map<string, string>();
  const order: string[] = [];
  const rejected: RejectedBlock[] = [];
  const warnings: string[] = [];
  const outside: string[] = [];

  let cur: { path: string; lines: string[] } | null = null;
  const close = (): void => {
    if (!cur) return;
    const reason = unsafePathReason(cur.path);
    if (reason) {
      rejected.push({ path: cur.path, reason });
    } else {
      const body = finish(cur.lines);
      if (byPath.has(cur.path) && looksLikePlaceholder(body) && !looksLikePlaceholder(byPath.get(cur.path)!)) {
        warnings.push("duplicate FILE block for " + cur.path + " elides code (\"... as above\"): kept the earlier, complete one");
      } else {
        if (byPath.has(cur.path)) {
          warnings.push("duplicate FILE block for " + cur.path + ": the last one wins");
          order.splice(order.indexOf(cur.path), 1);
        }
        byPath.set(cur.path, body);
        order.push(cur.path);
      }
    }
    cur = null;
  };

  for (const line of lines) {
    if (cur) {
      if (FOOTER.test(line)) {
        close();
        continue;
      }
      const h = HEADER.exec(line);
      if (h) {
        warnings.push("FILE block " + cur.path + " has no END FILE line before the next block; kept as written");
        close();
        cur = { path: cleanPath(h[1]!), lines: [] };
        continue;
      }
      cur.lines.push(line);
      continue;
    }
    const h = HEADER.exec(line);
    if (h) {
      cur = { path: cleanPath(h[1]!), lines: [] };
      continue;
    }
    outside.push(line);
  }
  const open = cur as { path: string; lines: string[] } | null;
  if (open) {
    warnings.push("FILE block " + open.path + " was never closed (answer cut off?): ignored");
  }
  if (order.length === 0 && rejected.length === 0 && !open) {
    const labeled = parseLabeledFences(lines);
    for (const f of labeled) {
      const reason = unsafePathReason(f.path);
      if (reason) rejected.push({ path: f.path, reason });
      else {
        if (byPath.has(f.path)) order.splice(order.indexOf(f.path), 1);
        byPath.set(f.path, f.content);
        order.push(f.path);
      }
    }
    if (labeled.length > 0) warnings.push("no === FILE markers; read " + labeled.length + " file(s) from \"FILE: path\" labels followed by code fences");
  }
  return { files: order.map((p) => ({ path: p, content: byPath.get(p)! })), rejected, warnings, outside: outside.join("\n").trim() };
}

/** Render blocks in the exact format the prompts ask for (used to show the model its own files). */
export function renderFileBlocks(files: ReadonlyArray<FileBlock>): string {
  return files
    .map((f) => "=== FILE: " + f.path + " ===\n" + (f.content.endsWith("\n") ? f.content : f.content + "\n") + "=== END FILE ===\n")
    .join("\n");
}
