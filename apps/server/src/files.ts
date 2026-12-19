// Run file browsing: the "source" side (original repo) and the "target" side (run workspace). Path-safe (SPEC §18).
import fs from "node:fs";
import path from "node:path";
import { UnsafePathError, isInside, safeJoin } from "@submigrate/core/util/paths";
import type { RunState } from "@submigrate/schemas";
import { HttpError } from "./errors";

export type Side = "source" | "target";

export const MAX_TREE_FILES = 5000;
export const MAX_FILE_BYTES = 1024 * 1024;

const SKIP_DIRS = new Set([
  ".git", "node_modules", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox",
  ".idea", ".vscode", "dist", "build", "target", ".next", ".cache", ".gradle",
]);

export function parseSide(raw: string | undefined): Side {
  if (raw === "source" || raw === "target") return raw;
  throw new HttpError(400, "bad_side", "side must be 'source' or 'target'");
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Folder holding one side of a run, or undefined when there is none (yet). */
export async function sideRoot(runDir: string, state: RunState, side: Side): Promise<string | undefined> {
  if (side === "target") {
    const ws = path.join(runDir, "workspace");
    return (await isDir(ws)) ? ws : undefined;
  }
  const cloned = path.join(runDir, "source");
  if (await isDir(cloned)) return cloned;
  const dir = state.input.sourceDir;
  if (state.input.kind === "path" && path.isAbsolute(dir) && (await isDir(dir))) return dir;
  return undefined;
}

export interface TreeEntry {
  path: string;
  bytes: number;
}

export interface Tree {
  side: Side;
  files: TreeEntry[];
  truncated: boolean;
}

/** Every regular file under root (relative, "/"-separated, sorted). Symlinks are never followed. */
export async function listTree(root: string, side: Side): Promise<Tree> {
  const files: TreeEntry[] = [];
  let truncated = false;
  async function walk(rel: string): Promise<void> {
    if (truncated) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (truncated) return;
      const childRel = rel ? rel + "/" + ent.name : ent.name;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        await walk(childRel);
      } else if (ent.isFile()) {
        if (files.length >= MAX_TREE_FILES) {
          truncated = true;
          return;
        }
        try {
          files.push({ path: childRel, bytes: (await fs.promises.stat(path.join(root, childRel))).size });
        } catch {
          // vanished while listing
        }
      }
    }
  }
  await walk("");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { side, files, truncated };
}

/** Read one text file below root. Rejects ".." / absolute paths / symlinks that leave root / binary / huge files. */
export async function readSideFile(root: string, rel: string | undefined): Promise<string> {
  if (!rel) throw new HttpError(400, "bad_path", "path is required");
  let full: string;
  try {
    full = safeJoin(root, rel);
  } catch (e) {
    if (e instanceof UnsafePathError) throw new HttpError(400, "unsafe_path", e.message);
    throw e;
  }
  let realRoot: string;
  let realFull: string;
  try {
    [realRoot, realFull] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(full)]);
  } catch {
    throw new HttpError(404, "file_not_found", "no such file: " + rel);
  }
  if (!isInside(realRoot, realFull)) throw new HttpError(403, "unsafe_path", "path leaves the run folder: " + rel);
  const st = await fs.promises.stat(realFull);
  if (!st.isFile()) throw new HttpError(404, "file_not_found", "not a file: " + rel);
  if (st.size > MAX_FILE_BYTES) throw new HttpError(413, "file_too_large", "file is larger than " + MAX_FILE_BYTES + " bytes");
  const buf = await fs.promises.readFile(realFull);
  if (buf.subarray(0, 8000).includes(0)) throw new HttpError(415, "binary_file", "binary files are not shown");
  return buf.toString("utf8");
}
