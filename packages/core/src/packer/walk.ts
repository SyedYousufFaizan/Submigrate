// Repository file list (SPEC §12.2): git ls-files or a folder walk, with skip rules.
import fs from "node:fs";
import path from "node:path";
import { runCmd } from "../util/proc";

export interface RepoFile {
  /** Repo-relative path with forward slashes. */
  path: string;
  /** Normalized text (BOM stripped, \n line endings). */
  content: string;
  /** UTF-8 bytes of the normalized content. */
  bytes: number;
}

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface WalkResult {
  files: RepoFile[];
  skipped: SkippedFile[];
  git: boolean;
}

export const SKIP_DIRS: ReadonlySet<string> = new Set([
  "node_modules", "vendor", "dist", "build", "target", ".venv", "venv", "__pycache__", ".git", ".tox", ".mypy_cache", "coverage",
]);

export const LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "Cargo.lock", "poetry.lock", "uv.lock", "go.sum",
]);

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "bmp", "ico", "icns", "webp", "tif", "tiff", "psd", "svgz", "heic", "avif"]);
const FONT_EXT = new Set(["ttf", "otf", "woff", "woff2", "eot"]);
const ARCHIVE_EXT = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "war", "whl", "egg", "zst", "lz4"]);

export const MAX_FILE_BYTES = 1024 * 1024;
const BINARY_SNIFF = 8 * 1024;

/** Byte-order comparison of two strings (UTF-8), for deterministic sorting. */
export function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Strip a UTF-8 BOM and normalize line endings to \n. */
export function normalizeText(s: string): string {
  let t = s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  if (t.includes("\r")) t = t.replace(/\r\n?/g, "\n");
  return t;
}

/** Skip reason from the path alone, or null. */
export function pathSkipReason(rel: string): string | null {
  const parts = rel.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (SKIP_DIRS.has(parts[i]!)) return "skipped directory " + parts[i];
  }
  const base = parts[parts.length - 1] ?? rel;
  if (LOCKFILES.has(base)) return "lockfile";
  if (/\.min\.(js|css|mjs|cjs)$/i.test(base)) return "minified";
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (IMAGE_EXT.has(ext)) return "image";
  if (FONT_EXT.has(ext)) return "font";
  if (ARCHIVE_EXT.has(ext)) return "archive";
  return null;
}

/** Read one file and decide whether to keep it. */
export async function readTextFile(abs: string): Promise<{ content: string; bytes: number } | { skip: string }> {
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(abs);
  } catch {
    return { skip: "missing" };
  }
  if (st.isSymbolicLink()) return { skip: "symlink" };
  if (st.isDirectory()) return { skip: "directory (submodule)" };
  if (!st.isFile()) return { skip: "not a regular file" };
  if (st.size > MAX_FILE_BYTES) return { skip: "over 1 MB (" + st.size + " bytes)" };
  const buf = await fs.promises.readFile(abs);
  if (buf.subarray(0, BINARY_SNIFF).includes(0)) return { skip: "binary" };
  const content = normalizeText(buf.toString("utf8"));
  return { content, bytes: Buffer.byteLength(content, "utf8") };
}

async function isGitWorkTree(dir: string): Promise<boolean> {
  try {
    const r = await runCmd(["git", "rev-parse", "--is-inside-work-tree"], { cwd: dir, timeoutMs: 30_000 });
    return r.exitCode === 0 && r.stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function gitListFiles(dir: string): Promise<string[]> {
  const r = await runCmd(["git", "-c", "core.quotepath=off", "ls-files", "-z"], { cwd: dir, timeoutMs: 120_000, maxOutputBytes: 256 * 1024 * 1024 });
  if (r.exitCode !== 0) throw new Error("git ls-files failed: " + r.stderr.trim().slice(0, 500));
  return r.stdout.split("\0").filter((p) => p.length > 0);
}

async function folderWalk(root: string, rel: string, out: string[], skipped: SkippedFile[]): Promise<void> {
  const entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
  entries.sort((a, b) => byteCompare(a.name, b.name));
  for (const e of entries) {
    const p = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) skipped.push({ path: p + "/", reason: "skipped directory " + e.name });
      else await folderWalk(root, p, out, skipped);
    } else {
      out.push(p);
    }
  }
}

/** List, filter and read every text file of a repository. Files are sorted by path (byte order). */
export async function walkRepo(sourceDir: string): Promise<WalkResult> {
  const root = path.resolve(sourceDir);
  const skipped: SkippedFile[] = [];
  const git = await isGitWorkTree(root);
  let candidates: string[];
  if (git) {
    candidates = await gitListFiles(root);
  } else {
    candidates = [];
    await folderWalk(root, "", candidates, skipped);
  }
  candidates = [...new Set(candidates)].sort(byteCompare);

  // Collapse files under a skipped directory into one entry per directory.
  const dirSkips = new Map<string, { reason: string; n: number }>();
  const files: RepoFile[] = [];
  for (const rel of candidates) {
    const parts = rel.split("/");
    const di = parts.slice(0, -1).findIndex((p) => SKIP_DIRS.has(p));
    if (di >= 0) {
      const key = parts.slice(0, di + 1).join("/") + "/";
      const cur = dirSkips.get(key) ?? { reason: "skipped directory " + parts[di], n: 0 };
      cur.n++;
      dirSkips.set(key, cur);
      continue;
    }
    const why = pathSkipReason(rel);
    if (why) {
      skipped.push({ path: rel, reason: why });
      continue;
    }
    const r = await readTextFile(path.join(root, rel));
    if ("skip" in r) {
      skipped.push({ path: rel, reason: r.skip });
      continue;
    }
    files.push({ path: rel, content: r.content, bytes: r.bytes });
  }
  for (const [p, v] of dirSkips) skipped.push({ path: p, reason: v.reason + " (" + v.n + " files)" });
  skipped.sort((a, b) => byteCompare(a.path, b.path));
  return { files, skipped, git };
}
