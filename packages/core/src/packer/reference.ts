// Section 4: target language & framework reference pack (SPEC §12.4).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCmd } from "../util/proc";
import { byteCompare, readTextFile } from "./walk";
import { estTokensForBytes } from "./git";

export interface RefCandidate {
  /** Path shown in the archive, e.g. "go-stdlib/strings/builder.go". Never absolute. */
  path: string;
  /** Absolute path on disk (never written into the prefix). */
  abs: string;
  /** Origin label for the manifest, e.g. "docs_corpus", "go-stdlib", "crates/serde_json". */
  source: string;
}

export interface RefSelected {
  path: string;
  source: string;
  content: string;
  bytes: number;
  /** Bytes of the framed FILE block in the archive. */
  blockBytes: number;
}

export interface ReferenceFill {
  files: RefSelected[];
  /** True when we stopped before using every candidate. */
  truncated: boolean;
  stats: Array<{ source: string; files: number; estTokens: number }>;
  notes: string[];
}

/** docs_corpus lives at the repo root (packages/core/src/packer → ../../../../docs_corpus). */
export const DOCS_CORPUS_DIR = path.resolve(import.meta.dirname, "../../../../docs_corpus");
const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

const ALIASES: Readonly<Record<string, string>> = {
  golang: "go",
  rs: "rust",
  ts: "typescript",
  py: "python",
  python3: "python",
};

export function normalizeLanguage(target: string): string {
  const t = target.trim().toLowerCase();
  return ALIASES[t] ?? t;
}

export const GO_PRIORITY: readonly string[] = [
  "errors", "fmt", "strings", "strconv", "unicode", "unicode/utf8", "unicode/utf16", "bytes", "sort", "slices", "maps", "cmp", "iter",
  "math", "math/big", "encoding/json", "reflect", "regexp", "regexp/syntax", "bufio", "io", "os", "testing", "container/list",
];

/** Extra relevant packages (JSON v2, lexers/parsers/ASTs, evaluators, CLI, timing) appended after the SPEC list. */
export const GO_EXTENDED: readonly string[] = [
  "encoding/json/jsontext", "encoding/json/v2", "encoding/json/internal", "encoding/json/internal/jsonwire", "encoding/json/internal/jsonflags",
  "encoding/json/internal/jsonopts", "text/template/parse", "text/template", "internal/fmtsort", "go/token", "go/scanner", "go/ast", "go/parser",
  "text/scanner", "math/bits", "container/heap", "flag", "sync", "time", "testing/quick", "go/printer", "go/format", "go/constant",
];

/** Go documents shipped in $GOROOT/doc (the language spec). */
const GO_DOCS: readonly string[] = ["go_spec.html"];

const RUST_PRIORITY: readonly string[] = [
  "core/src/str", "core/src/char", "core/src/option.rs", "core/src/result.rs", "core/src/iter", "core/src/cmp.rs", "core/src/fmt", "core/src/num",
  "alloc/src/string.rs", "alloc/src/vec", "alloc/src/collections", "alloc/src/boxed.rs", "alloc/src/fmt.rs",
  "std/src/collections", "std/src/io", "std/src/error.rs",
];
const RUST_CRATES: readonly string[] = ["serde", "serde_core", "serde_json"];

const PY_PRIORITY: readonly string[] = [
  "json", "re", "collections", "functools", "itertools", "typing", "decimal", "numbers", "dataclasses", "enum", "abc", "string", "unittest",
];

/** Platform-specific Go files that only add noise for a portable library. */
const GO_NONPORTABLE =
  /_(windows|plan9|wasip1|js|wasm|aix|solaris|illumos|dragonfly|freebsd|netbsd|openbsd|zos|ios|android|hurd|386|amd64|arm|arm64|loong64|mips|mipsle|mips64|mips64le|mips64x|mipsx|ppc64|ppc64le|ppc64x|riscv64|s390x)(_[a-z0-9]+)?\.go$/;
/** Generated data tables (not idioms). */
const GO_NOISE = new Set(["unicode/tables.go"]);

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** All files under dir (recursive), relative, sorted by byte order. */
async function listRecursive(dir: string, keep: (rel: string) => boolean, rel = ""): Promise<string[]> {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => byteCompare(a.name, b.name));
  for (const e of entries) {
    const p = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) out.push(...(await listRecursive(dir, keep, p)));
    else if (e.isFile() && keep(p)) out.push(p);
  }
  return out;
}

async function goCandidates(notes: string[], packages: readonly string[], extended: readonly string[]): Promise<RefCandidate[]> {
  let goroot = "";
  try {
    const r = await runCmd(["go", "env", "GOROOT"], { cwd: os.tmpdir(), timeoutMs: 30_000 });
    if (r.exitCode === 0) goroot = r.stdout.trim();
  } catch {
    // go not installed
  }
  if (!goroot || !(await isDir(path.join(goroot, "src")))) {
    notes.push("Go standard library not found (go env GOROOT failed); go-stdlib skipped");
    return [];
  }
  const src = path.join(goroot, "src");
  const out: RefCandidate[] = [];
  const addPackage = async (pkg: string): Promise<void> => {
    const dir = path.join(src, pkg);
    let names: string[];
    try {
      names = (await fs.promises.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
    } catch {
      notes.push("go-stdlib/" + pkg + " not found");
      return;
    }
    names = names
      .filter((n) => n.endsWith(".go") && !n.endsWith("_test.go") && !GO_NONPORTABLE.test(n) && !GO_NOISE.has(pkg + "/" + n))
      .sort(byteCompare);
    for (const n of names) out.push({ path: "go-stdlib/" + pkg + "/" + n, abs: path.join(dir, n), source: "go-stdlib" });
  };
  for (const pkg of packages) await addPackage(pkg);
  for (const d of GO_DOCS) {
    const abs = path.join(goroot, "doc", d);
    if (await isFile(abs)) out.push({ path: "go-doc/" + d, abs, source: "go-doc" });
    else notes.push("go-doc/" + d + " not found");
  }
  for (const pkg of extended) await addPackage(pkg);
  return out;
}

function versionKey(v: string): number[] {
  return v.split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
}

function compareVersions(a: string, b: string): number {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d !== 0) return d;
  }
  return byteCompare(a, b);
}

const rustKeep = (rel: string): boolean =>
  rel.endsWith(".rs") && !/(^|\/)(tests|benches)\//.test(rel) && !/(^|\/)tests?\.rs$/.test(rel);

async function rustCandidates(notes: string[]): Promise<RefCandidate[]> {
  const out: RefCandidate[] = [];
  let sysroot = "";
  try {
    const r = await runCmd(["rustc", "--print", "sysroot"], { cwd: os.tmpdir(), timeoutMs: 30_000 });
    if (r.exitCode === 0) sysroot = r.stdout.trim();
  } catch {
    // rustc not installed
  }
  const lib = sysroot ? path.join(sysroot, "lib/rustlib/src/rust/library") : "";
  if (!lib || !(await isDir(lib))) {
    notes.push("Rust std source not found (run: rustup component add rust-src); rust-std skipped");
  } else {
    for (const item of RUST_PRIORITY) {
      const abs = path.join(lib, item);
      if (item.endsWith(".rs")) {
        if (await isFile(abs)) out.push({ path: "rust-std/" + item, abs, source: "rust-std" });
        else notes.push("rust-std/" + item + " not found");
      } else if (await isDir(abs)) {
        for (const rel of await listRecursive(abs, rustKeep)) out.push({ path: "rust-std/" + item + "/" + rel, abs: path.join(abs, rel), source: "rust-std" });
      } else notes.push("rust-std/" + item + " not found");
    }
  }
  const registry = path.join(os.homedir(), ".cargo/registry/src");
  let indexes: string[] = [];
  try {
    indexes = (await fs.promises.readdir(registry)).sort(byteCompare);
  } catch {
    // no registry
  }
  for (const crate of RUST_CRATES) {
    const re = new RegExp("^" + crate + "-(\\d+\\.\\d+\\.\\d+.*)$");
    let best: { version: string; dir: string } | undefined;
    for (const idx of indexes) {
      let names: string[] = [];
      try {
        names = await fs.promises.readdir(path.join(registry, idx));
      } catch {
        continue;
      }
      for (const n of names) {
        const m = re.exec(n);
        if (!m) continue;
        if (!best || compareVersions(m[1]!, best.version) > 0) best = { version: m[1]!, dir: path.join(registry, idx, n) };
      }
    }
    if (!best) {
      notes.push("crate " + crate + " not in ~/.cargo/registry; skipped");
      continue;
    }
    const srcDir = path.join(best.dir, "src");
    for (const rel of await listRecursive(srcDir, rustKeep)) {
      out.push({ path: "crates/" + crate + "/src/" + rel, abs: path.join(srcDir, rel), source: "crates/" + crate });
    }
  }
  return out;
}

async function tsCandidates(notes: string[]): Promise<RefCandidate[]> {
  const dir = path.join(REPO_ROOT, "node_modules/typescript/lib");
  let names: string[] = [];
  try {
    names = (await fs.promises.readdir(dir)).filter((n) => /^lib\.es20.*\.d\.ts$/.test(n)).sort(byteCompare);
  } catch {
    // missing
  }
  if (names.length === 0) {
    notes.push("TypeScript lib.es20*.d.ts not found in node_modules/typescript/lib; ts-lib skipped");
    return [];
  }
  return names.map((n) => ({ path: "ts-lib/" + n, abs: path.join(dir, n), source: "ts-lib" }));
}

const pyKeep = (rel: string): boolean => rel.endsWith(".py") && !/(^|\/)tests?\//.test(rel) && !/(^|\/)test_[^/]*\.py$/.test(rel);

async function pythonCandidates(notes: string[]): Promise<RefCandidate[]> {
  let stdlib = "";
  try {
    const r = await runCmd(["python3", "-c", "import sysconfig;print(sysconfig.get_paths()['stdlib'])"], { cwd: os.tmpdir(), timeoutMs: 30_000 });
    if (r.exitCode === 0) stdlib = r.stdout.trim();
  } catch {
    // python3 not installed
  }
  if (!stdlib || !(await isDir(stdlib))) {
    notes.push("Python stdlib not found (python3 failed); py-stdlib skipped");
    return [];
  }
  const out: RefCandidate[] = [];
  for (const mod of PY_PRIORITY) {
    const dir = path.join(stdlib, mod);
    if (await isDir(dir)) {
      for (const rel of await listRecursive(dir, pyKeep)) out.push({ path: "py-stdlib/" + mod + "/" + rel, abs: path.join(dir, rel), source: "py-stdlib" });
      continue;
    }
    const files = [mod + ".py", ...(mod === "decimal" ? ["_pydecimal.py"] : [])];
    let found = false;
    for (const f of files) {
      if (await isFile(path.join(stdlib, f))) {
        out.push({ path: "py-stdlib/" + f, abs: path.join(stdlib, f), source: "py-stdlib" });
        found = true;
      }
    }
    if (!found) notes.push("py-stdlib/" + mod + " has no Python source (built-in module); skipped");
  }
  return out;
}

/** Every candidate file for a target language, in priority order. Nothing is read yet. */
export async function referenceCandidates(target: string, o: { goPackages?: readonly string[]; goExtended?: readonly string[] } = {}): Promise<{ language: string; candidates: RefCandidate[]; notes: string[] }> {
  const language = normalizeLanguage(target);
  const notes: string[] = [];
  const candidates: RefCandidate[] = [];
  const doc = path.join(DOCS_CORPUS_DIR, language + ".md");
  if (await isFile(doc)) candidates.push({ path: "docs_corpus/" + language + ".md", abs: doc, source: "docs_corpus" });
  else notes.push("docs_corpus/" + language + ".md missing; skipped");
  if (language === "go") candidates.push(...(await goCandidates(notes, o.goPackages ?? GO_PRIORITY, o.goExtended ?? GO_EXTENDED)));
  else if (language === "rust") candidates.push(...(await rustCandidates(notes)));
  else if (language === "typescript") candidates.push(...(await tsCandidates(notes)));
  else if (language === "python") candidates.push(...(await pythonCandidates(notes)));
  else notes.push("no standard-library reference list for " + language);
  return { language, candidates, notes };
}

/** Frame one file exactly as the archive does. */
export function frameFile(p: string, content: string): string {
  const body = content.length === 0 || content.endsWith("\n") ? content : content + "\n";
  const lines = body.length === 0 ? 0 : body.split("\n").length - 1;
  return "--- FILE: " + p + " (" + lines + " lines) ---\n" + body + "--- END FILE ---\n";
}

/** Read candidates in order and keep them until the next one would exceed the token or byte budget. */
export async function fillReference(
  candidates: readonly RefCandidate[],
  budgetTokens: number,
  budgetBytes: number,
): Promise<{ files: RefSelected[]; truncated: boolean; stats: ReferenceFill["stats"] }> {
  const files: RefSelected[] = [];
  let used = 0;
  let truncated = false;
  for (const c of candidates) {
    const r = await readTextFile(c.abs);
    if ("skip" in r) continue;
    const blockBytes = Buffer.byteLength(frameFile(c.path, r.content), "utf8");
    if (estTokensForBytes(used + blockBytes) > budgetTokens || used + blockBytes > budgetBytes) {
      truncated = true;
      break;
    }
    used += blockBytes;
    files.push({ path: c.path, source: c.source, content: r.content, bytes: r.bytes, blockBytes });
  }
  const bySource = new Map<string, { files: number; bytes: number }>();
  for (const f of files) {
    const s = bySource.get(f.source) ?? { files: 0, bytes: 0 };
    s.files++;
    s.bytes += f.blockBytes;
    bySource.set(f.source, s);
  }
  const stats = [...bySource.entries()].map(([source, s]) => ({ source, files: s.files, estTokens: estTokensForBytes(s.bytes) }));
  return { files, truncated, stats };
}
